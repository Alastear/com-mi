import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { ORDER_STATUSES } from "@/lib/types";
import { isTerminal } from "@/lib/orders/state-machine";
import { REFERENCE_QUOTA, MAX_IMAGE_BYTES } from "./rules";
import { admittingService, cancelAttemptSql, claimReferencesSql, discardSql, downloadFileSql, draftFilesSql, finishSql, isReferenceConflict,
  lockBuyerSql, orderFilesSql, previouslySentSql, reserveSql, storeReadySql, sweepSql, type Viewer } from "./sql";

test("reference migration, private ACL, idempotent reservations, transactional claims and retention", async t => {
  const pg = new PGlite(); t.after(() => pg.close());
  const db = drizzle(pg), dir = new URL("../db/migrations/",import.meta.url);
  for (const name of (await readdir(dir)).filter(f => f.endsWith(".sql") && f < "0032").sort()) await pg.exec(await readFile(new URL(name,dir),"utf8"));
  assert.equal((await db.execute(storeReadySql)).rows[0].ready,false);
  await pg.exec(await readFile(new URL("0032_private_brief_references.sql",dir),"utf8"));
  assert.equal((await db.execute(storeReadySql)).rows[0].ready,true);
  await pg.exec(`insert into "user"(id,name,email,plan) select x,x,x||'@example.invalid','free' from unnest(array['artist','other','buyer','second']) t(x);
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,'token-'||id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name,is_published,status) values ('pa','artist','A',true,'open'),('pb','other','B',true,'waitlist');
    insert into service(id,creator_page_id,slug,title) values ('a','pa','a','A'),('c','pa','c','C'),('b','pb','b','B');`);
  const actor = (id:string):Viewer => ({userId:id,sessionId:`s-${id}`});
  const buyer = actor("buyer"), second = actor("second"), artist = actor("artist");
  const permitted = async (s:string,v:Viewer|null,env="production") => (await db.execute(sql`select ${admittingService(s,v,env)} as ok`)).rows[0].ok;
  assert.equal(await permitted("a",buyer),false);
  await pg.exec(`insert into capability_rollout(capability,status) values ('reference_uploads','beta');
    insert into capability_cohort(capability,creator_page_id,cohort) values ('reference_uploads','pa','internal')`);
  assert.equal(await permitted("a",buyer,"staging"),true); assert.equal(await permitted("a",buyer),false);
  await pg.exec("update capability_cohort set cohort='beta'");
  assert.equal(await permitted("a",null),true); assert.equal(await permitted("a",artist),false); assert.equal(await permitted("b",buyer),false);

  const reserve = async (id:string, options:{s?:string;v?:Viewer;digest?:string;requestId?:string;bytes?:number}={}) => {
    const v = options.v ?? buyer;
    return db.transaction(async tx => {
      await tx.execute(lockBuyerSql(v.userId));
      return (await tx.execute(reserveSql(v,{id,serviceId:options.s??"a",filename:`${id}.webp`,
        bytes:options.bytes??100,digest:options.digest??id,requestId:options.requestId??id}))).rows[0];
    });
  };
  const get = async (id:string,v:Viewer) => (await db.execute(downloadFileSql(id,v))).rows.length;
  const list = async (id:string,v:Viewer) => (await db.execute(orderFilesSql(id,v))).rows.map(x=>x.id);
  const finish = async (id:string,v=buyer) => (await db.execute(finishSql(id,"a",v))).rows.length;
  const claim = (order:string,ids:string[],v=buyer,s="a") => db.transaction(async tx => {
    await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,service_id) values (${order},${order},'pa',${v.userId},${s})`);
    await tx.execute(claimReferencesSql(order,s,ids,v));
  });
  await t.test("only a verified intent is readable; retries use the same immutable object and quota slot",async () => {
    assert.equal((await reserve("r1")).ready,false); assert.equal(await get("r1",buyer),0);
    await assert.rejects(claim("unready",["r1"]),isReferenceConflict);
    assert.equal((await reserve("different-id",{requestId:"r1",digest:"r1"})).id,"r1");
    assert.equal((await reserve("other-pixels",{requestId:"r1"})).error,"changed");
    assert.equal(await finish("r1",second),0); assert.equal(await finish("r1"),1);
    assert.equal((await reserve("reselected",{digest:"r1"})).ready,true);
    assert.equal(await get("r1",buyer),1); assert.equal(await get("r1",artist),0); assert.equal(await get("r1",second),0);
    assert.deepEqual((await db.execute(draftFilesSql("a",second))).rows,[]);
    for (let i=2; i<=5; i++) await reserve(`r${i}`);
    assert.equal((await reserve("six")).error,"limit");
    assert.equal((await reserve("bref",{s:"b"})).error,"unavailable");
    // Stored bytes, including other services and pending reservations, belong to the buyer, not the shop.
    const n = Math.floor(REFERENCE_QUOTA/MAX_IMAGE_BYTES);
    await pg.query(`insert into order_reference(id,buyer_id,service_id,request_id,digest,filename,bytes)
      select 'bulk'||i,'second','c','bulk'||i,'digest','x.webp',$1 from generate_series(1,$2::int) t(i)`,[MAX_IMAGE_BYTES,n]);
    assert.equal((await reserve("over",{v:second,bytes:MAX_IMAGE_BYTES})).error,"quota");
    assert.equal((await reserve("small",{v:second})).error,null);
  });
  await t.test("partial, cross-service, cross-account, paused or duplicate claims cannot leave a second order",async () => {
    await finish("r2");
    await assert.rejects(claim("partial",["r1","missing"]),isReferenceConflict);
    await assert.rejects(claim("elsewhere",["r1"],buyer,"c"),isReferenceConflict);
    await assert.rejects(claim("wrongbuyer",["r1"],second),isReferenceConflict);
    await pg.exec("update capability_rollout set status='paused'");
    await assert.rejects(claim("paused",["r1"]),isReferenceConflict);
    await pg.exec("update capability_rollout set status='beta'");
    await claim("first",["r2","r1"]);
    await assert.rejects(claim("duplicate",["r2","r1"]),isReferenceConflict);
    assert.deepEqual((await pg.query('select id from "order"')).rows,[{id:"first"}]);
    assert.deepEqual((await db.execute(previouslySentSql("a",["r1","r2"],buyer))).rows,[{code:"first"}]);
    assert.deepEqual((await db.execute(previouslySentSql("a",["r1"],buyer))).rows,[]);
    await pg.exec("update capability_cohort set cohort='revoked'; update service set deleted_at=now() where id='a'");
    assert.deepEqual(await list("first",artist),["r2","r1"]); assert.deepEqual(await list("first",second),[]);
    assert.equal(await get("r1",artist),1); assert.equal(await get("r1",buyer),1); assert.equal(await get("r1",actor("other")),0);
    assert.equal((await db.execute(discardSql("r1",buyer))).rows.length,0);
    await pg.exec("delete from session where user_id='artist'");
    assert.equal(await get("r1",artist),0); assert.deepEqual(await list("first",artist),[]);
  });
  await t.test("draft cleanup cannot seize a claimed file; a retired draft can never become an attachment", async () => {
    await pg.exec("update service set deleted_at=null; update capability_cohort set cohort='beta'");
    await finish("r3"); await finish("r4");
    assert.equal((await db.execute(discardSql("r3",second))).rows.length,0);
    assert.equal((await db.execute(discardSql("r3",buyer))).rows.length,1);
    await pg.exec("update order_reference set last_write_at=now()-interval '3 minutes'; update order_reference set expires_at=now()-interval '1 second' where id='r4'");
    assert.deepEqual((await db.execute(sweepSql(true))).rows.map(x=>x.id).sort(),["r3","r4"]);
    assert.equal(await get("r4",buyer),0); assert.equal(await get("r2",buyer),1);
    await db.execute(sweepSql(false));
    await assert.rejects(claim("retired",["r3"]),isReferenceConflict);
    await assert.rejects(claim("expired",["r4"]),isReferenceConflict);
    assert.equal(await finish("r3"),0);
    // A failed object deletion must leave a durable retry receipt.
    assert.deepEqual((await db.execute(sweepSql(false))).rows.map(x=>x.id).sort(),["r3","r4"]);
  });
  await t.test("skipping a lost upload response cancels the pending request, in either arrival order",async () => {
    const cancel = (request:string,id:string) => db.execute(cancelAttemptSql(buyer,"a",request,id));
    await cancel("skip-first","receipt");
    assert.equal((await reserve("late",{requestId:"skip-first"})).error,"changed");
    await reserve("lost-response"); await finish("lost-response"); await cancel("lost-response","unused");
    assert.equal(await get("lost-response",buyer),0); assert.equal(await finish("lost-response"),0);
    await cancel("r1","not-used"); assert.equal(await get("r1",buyer),1);
  });
  await t.test("all terminal paths start a 30-day clock exactly once; order deletion retains a cleanup receipt", async () => {
    for (const status of ORDER_STATUSES.filter(isTerminal)) {
      const id=`term-${status}`, ord=`order-${status}`;
      await reserve(id); await finish(id); await claim(ord,[id]);
      await pg.query('update "order" set status=$1 where id=$2',[status,ord]);
      assert.equal((await pg.query<{days:number}>("select round(extract(epoch from (expires_at-now()))/86400)::int days from order_reference where id=$1",[id])).rows[0].days,30);
      await pg.query("update order_reference set expires_at=now()-interval '1 day',last_write_at=now()-interval '1 hour' where id=$1",[id]);
      await pg.query('update "order" set status=status,updated_at=now() where id=$1',[ord]);
      assert.equal(await get(id,buyer),0); assert.ok((await db.execute(sweepSql(true))).rows.some(x=>x.id===id));
    }
    await pg.exec(`delete from "order" where id='first'`);
    assert.equal(await get("r2",buyer),0); assert.ok((await db.execute(sweepSql(true))).rows.some(x=>x.id==="r2"));
  });
});
