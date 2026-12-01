import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { legacyBrief, presetForm, publicBrief } from "./form";
import { insertBriefSnapshotSql, isStaleBriefSnapshot, writeFormSql, type BriefGuard } from "./sql";

test("migrate old answers, isolate service drafts, publish with CAS, roll back stale orders and freeze history", async t => {
  const pg=new PGlite();t.after(()=>pg.close());
  const db=drizzle(pg), dir=new URL("../db/migrations/",import.meta.url);
  const files=(await readdir(dir)).filter(f=>f.endsWith(".sql")).sort();
  for(const f of files.filter(f=>f<"0031")) await pg.exec(await readFile(new URL(f,dir),"utf8"));
  await pg.exec(`insert into "user"(id,name,email,plan) select x,x,x||'@example.invalid','pro' from unnest(array['a','b','c']) u(x);
    insert into creator_page(id,user_id,display_name,is_published,status) values ('pa','a','A',true,'open'),('pb','b','B',true,'open');
    insert into service(id,creator_page_id,slug,title) values ('sa','pa','s','A'),('sb','pb','s','B');
    insert into "order"(id,code,creator_page_id,client_user_id,service_id) values ('old','OLD','pa','c','sa');
    insert into order_answer(id,order_id,field_key,field_label,value) values ('oa','old','detail','Original label','"Original answer"');`);
  await pg.exec(await readFile(new URL("0031_service_brief_versions.sql",dir),"utf8"));
  const history=await pg.query<{version_id:string;fields:{label:string}[]}>("select * from order_brief_snapshot where order_id='old'");
  assert.equal(history.rows[0].version_id,"legacy-v1");assert.equal(history.rows[0].fields[0].label,"Original label");
  await pg.exec(`insert into capability_rollout (capability,status) values ('custom_brief','beta');
    insert into capability_cohort(capability,creator_page_id,cohort) values ('custom_brief','pa','beta'),('custom_brief','pb','beta');`);
  const g:BriefGuard={serviceId:"sa",expired:false,shop:{creatorPageId:"pa",userId:"a",ownerUserId:"a",isDemo:false,userSuspended:false,shopSuspended:false,
    plan:"pro",planUntil:null,inInternalCohort:false,inBetaCohort:false,rollouts:{custom_brief:{status:"beta",cohort:"beta"}}}};
  const v1=presetForm("illustration"),v2=presetForm("emote"),en=getDictionary("en");
  const write=async(guard:BriefGuard,rev:number,form:typeof v1,version:string|null)=>(await db.execute(writeFormSql(guard,rev,form,version))).rows;
  assert.deepEqual(await write({...g,serviceId:"sb"},0,v1,null),[]);
  assert.deepEqual(await write(g,0,v1,"v1"),[]); // Can only publish the saved draft.
  assert.equal((await write(g,0,v1,null)).length,1);
  assert.deepEqual(await write(g,0,v2,null),[]);
  assert.deepEqual(await write(g,1,v2,"wrong"),[]);
  assert.equal((await write(g,1,v1,"v1")).length,1);
  assert.deepEqual(await write(g,2,v1,"duplicate"),[]);
  assert.equal((await write(g,2,v2,null)).length,1);
  assert.deepEqual((await pg.query("select published_version_id from brief_form")).rows,[{published_version_id:"v1"}]);
  const shown=publicBrief("v1",v1.fields,en);
  await pg.exec(`insert into "order"(id,code,creator_page_id,client_user_id,service_id) values ('new','NEW','pa','c','sa')`);
  await db.execute(insertBriefSnapshotSql("new",g,"v1",shown));
  assert.equal((await write(g,3,v2,"v2")).length,1);
  async function stale(guard:BriefGuard,version:string|null|undefined) {
    await assert.rejects(db.transaction(async tx=>{
      await tx.execute(sql`insert into "order"(id,code,creator_page_id,client_user_id,service_id) values ('stale','STALE','pa','c','sa')`);
      await tx.execute(insertBriefSnapshotSql("stale",guard,version,version ? shown : legacyBrief(en)));
    }),isStaleBriefSnapshot);
    assert.equal((await pg.query("select id from \"order\" where id='stale'")).rows.length,0);
  }
  await stale(g,"v1");await stale(g,null);
  await pg.exec("update capability_cohort set cohort='revoked' where creator_page_id='pa'");
  assert.deepEqual(await write(g,4,v1,null),[]);await stale(g,"v2");
  await pg.exec(`update capability_cohort set cohort='beta'; update "user" set plan_until=now() where id='a'`);
  assert.deepEqual(await write(g,4,v1,null),[]);await stale(g,"v2");
  await assert.rejects(pg.exec("update brief_form_version set definition='{}' where id='v1'"),/immutable/);
  await pg.exec("update service set deleted_at=now() where id='sa'");
  assert.deepEqual((await pg.query<{fields:typeof shown.fields}>("select fields from order_brief_snapshot where order_id='new'")).rows[0].fields,shown.fields);
  assert.deepEqual((await pg.query("select field_label,value from order_answer where order_id='old'")).rows,[{field_label:"Original label",value:"Original answer"}]);
  assert.equal((await pg.query<{n:number}>("select count(*)::int as n from brief_form_version")).rows[0].n,2);
});
