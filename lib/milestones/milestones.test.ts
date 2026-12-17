import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { canIssue, readySql, reportGuard, staged, wholeOrderDelivery } from "./access";
import { consentSql, scheduleSql } from "./agreement";
import { viewSql, type View } from "./read";
import { Command, dueForStages, milestonePanels, Schedule, total } from "./rules";
import { commandSql, fileWindow, issuanceSql } from "./work";

const code = "ABCDEF23", order = "job", agreement = "mil_first";
const artist = { userId: "artist", sessionId: "s-artist" };
const client = { userId: "client", sessionId: "s-client" };
const stranger = { userId: "other", sessionId: "s-other" };
const stages = [20000,30000,50000].map((amountCents,i) => ({
  label: `Stage ${i+1}`, day: i*3+1, scope: "Drawing", criteria: "Matches brief", amountCents, revisions: 1,
}));

test("milestone constraints reject ambiguous terms, extra actors, fractional and unbounded prices", () => {
  assert.ok(Schedule.safeParse(stages).success);
  for (const change of [{day:0},{day:4},{scope:" "},{criteria:""},{amountCents:1},{amountCents:0},
    {amountCents:50_000_000},{revisions:21},{revisions:0.5},{actor:"creator"}]) {
    assert.equal(Schedule.safeParse([{...stages[0],...change},...stages.slice(1)]).success,false);
  }
  const move = { code, agreement, action:"approve", version:1, position:1, preview:"a" };
  for (const change of [{preview:""},{position:0},{version:-1},{userId:"client"},{action:"force"}]) {
    assert.equal(Command.safeParse({...move,...change}).success,false);
  }
});

test("MIL: real migrations, consent, ledger, review, release and compatibility", async t => {
  const pg = new PGlite(), db = drizzle(pg);
  t.after(() => pg.close());
  const q = async <T extends Record<string,unknown> = Record<string,unknown>>(s: SQL) => (await db.execute(s)).rows as T[];
  const dir = new URL("../db/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()) {
    if (file.startsWith("0039")) {
      assert.deepEqual(await q(readySql),[{ready:false}]);
      assert.deepEqual(await q(sql`select ${staged(order)} as staged`),[{staged:false}]);
    }
    await pg.exec(await readFile(new URL(file,dir),"utf8"));
  }
  assert.deepEqual(await q(readySql),[{ready:true}]);
  await pg.exec(`insert into "user"(id,name,email,handle) select id,id,id||'@example.invalid',id
      from unnest(array['artist','client','other']) id;
    insert into session(id,user_id,token,expires_at) select 's-'||id,id,id,now()+interval '1 hour' from "user";
    insert into creator_page(id,user_id,display_name) values('shop','artist','Shop');
    insert into capability_rollout(capability,status) values('milestones','beta');
    insert into capability_cohort(capability,creator_page_id,cohort) values('milestones','shop','beta');
    insert into "order"(id,code,creator_page_id,client_user_id,status)
      values('job','ABCDEF23','shop','client','quoted'),('legacy','ABCDEF24','shop','client','accepted');`);
  const create = async (id: string, quote: string, deposit: number) => {
    await q(sql`insert into order_quote(id,order_id,created_by_user_id,lines,subtotal_cents,total_cents,deposit_cents)
      values(${quote},${id},'artist',${JSON.stringify(stages)}::jsonb,100000,100000,${deposit})`);
    await q(scheduleSql(quote,stages));
  };
  await create(order,agreement,50000);
  const view = async () => (await q<View>(viewSql(order,client.userId)))[0].plan!;
  const run = async (user: typeof artist,x: Record<string,unknown>) => (await q(commandSql(user,order,Command.parse({
    code,agreement,...x,
  }),"sandbox"))).length;
  const payment = async (id:string, cents:number, target=order) => {
    await q(sql`insert into payment_record(id,order_id,amount_cents,verified_at) values(${id},${target},${cents},now())`);
    await sync(target);
  };
  async function sync(target=order) {
    await q(sql`update "order" set amount_paid_cents=(select coalesce(sum(amount_cents),0) from payment_record
      where order_id=${target} and verified_at is not null and voided_at is null and rejected_at is null) where id=${target}`);
  }
  const voidPay = async (id:string,target=order) => {
    await q(sql`update payment_record set voided_at=now() where id=${id}`);
    await sync(target);
  };
  const move = (action:string,version:number,position=1) => ({action,version,position});
  const start = move("start",0);
  const deliveryId = (n: number) => `${n === stages.length ? "dlv" : "msd"}_${n}`;
  const handovers = () => q(sql`select d.id from delivery d where d.order_id=${order}
    and d.released_at is not null and ${wholeOrderDelivery}`);
  const stageFiles = async (n:number) => {
    await q(sql`insert into media(id,owner_user_id,order_id,kind,access,pathname,url,content_type,status,is_watermarked)
      values(${`w${n}`},'artist','job','wip','private',${`w${n}`},'','image/webp','linked',true),
      (${`f${n}`},'artist','job',${n===3?"final":"milestone"},'private',${`f${n}`},'','image/png','linked',false)`);
    await q(sql`insert into delivery(id,order_id,media_ids) values(${deliveryId(n)},'job',${JSON.stringify([`f${n}`])}::jsonb)`);
  };
  const submit = (n:number, version=1) => ({...move("submit",version,n),preview:`w${n}`,delivery:deliveryId(n),files:[`f${n}`]});
  const download = (n:number,user=client) => q(issuanceSql(user,order,deliveryId(n),`f${n}`,new Date(Date.now()+900000).toISOString()));
  const canReport = async (target:number, amount:number, id=agreement, v=client) =>
    (await q(sql`select ${reportGuard(order,v,false,id,target,amount)} as ok`))[0].ok;
  await t.test("an eligible owner and real client must agree on this quote exactly once",async () => {
    assert.equal((await q(sql`select ${canIssue(order,artist,false)} as ok`))[0].ok,false);
    assert.equal((await q(sql`select ${canIssue(order,artist,true)} as ok`))[0].ok,true);
    assert.equal((await q(sql`select ${canIssue(order,stranger,true)} as ok`))[0].ok,false);
    assert.deepEqual(await q(viewSql(order,"other")),[]);
    for (const v of [artist,stranger,{...client,sessionId:artist.sessionId}]) assert.deepEqual(await q(consentSql(v,order,agreement)),[]);
    await pg.exec("update capability_rollout set status='paused'");
    assert.deepEqual(await q(consentSql(client,order,agreement)),[]);
    await pg.exec("update capability_rollout set status='beta'");
    assert.equal((await q(consentSql(client,order,agreement))).length,1);
    assert.deepEqual(await q(consentSql(client,order,agreement)),[]);
    assert.equal((await view()).progress.length,3);
    await assert.rejects(pg.exec("update milestone_agreement_version set total_cents=200"));
    await payment("old",12000,"legacy");
    assert.deepEqual(await q(sql`select * from payment_allocation where order_id='legacy'`),[]);
    assert.equal(await run(artist,start),0);
  });
  await t.test("partial migration, expired quote, wrong party and suspended parties fail closed",async () => {
    await pg.exec("alter table payment_record disable trigger milestone_allocate");
    assert.deepEqual(await q(readySql),[{ready:false}]);
    await pg.exec("alter table payment_record enable trigger milestone_allocate");
    assert.equal(await canReport(0,50000),true);
    for (const user of [artist,stranger,{...client,sessionId:"expired"}]) {
      assert.equal(await canReport(0,50000,agreement,user),false);
    }
    assert.equal(await canReport(0,50100),false);
    assert.equal(await canReport(1,100),false);
    assert.equal(await canReport(0,100,"mil_stale"),false);
    await pg.exec(`insert into "order"(id,code,creator_page_id,client_user_id,status) values('expired','ABCDEF25','shop','client','quoted')`);
    await create("expired","mil_expired",0);
    await pg.exec("update order_quote set expires_at=now() where order_id='expired'");
    assert.deepEqual(await q(consentSql(client,"expired","mil_expired")),[]);
    for (const table of ['"user"', "creator_page"]) {
      await pg.exec(`update ${table} set suspended_at=now()`);
      assert.equal(await canReport(0,50000),false);
      await pg.exec(`update ${table} set suspended_at=null`);
    }
  });
  await t.test("consent cannot rewrite a funded stage or a stale proposal; deposit crosses stages once",async () => {
    const proposed = stages.map((s,i) => i===0 ? {...s,amountCents:10000}:s);
    assert.equal(await run(client,{action:"propose",stages:proposed}),0);
    assert.equal(await run(artist,{action:"propose",stages:proposed}),1);
    const proposal = (await view()).proposal!.id;
    await payment("deposit",50000);
    assert.equal(await run(client,{action:"accept",proposal}),0);
    assert.equal(await run(client,{action:"decline",proposal}),1);
    assert.equal(await run(artist,{action:"propose",stages:proposed}),0);
    const plan=await view();
    assert.deepEqual(plan.progress.map(row=>row.paid),[20000,30000,0]);
    assert.deepEqual(plan.allocations.deposit,[{position:1,amountCents:20000},{position:2,amountCents:30000}]);
    assert.equal(dueForStages(plan,50000,50000),0);
    assert.equal(dueForStages(plan,50000,30000),20000);
    assert.equal(await canReport(3,100),false);
    await assert.rejects(payment("over",50100));
    await assert.rejects(pg.exec("delete from payment_allocation"));
    await pg.exec("update capability_rollout set status='paused'");
  });
  await t.test("only valid actors can submit, request edits, recall or approve the exact review",async () => {
    assert.equal(await run(client,start),0);
    assert.equal(await run(artist,move("start",0,2)),0);
    assert.equal(await run(artist,start),1);
    assert.equal(await run(artist,start),0);
    const stageKey = `${agreement}:1:1`;
    const canUpload = async (kind:string,key?:string) =>
      (await q(sql`select ${fileWindow(order,kind,{stageKey:key})} as ok`))[0].ok;
    assert.equal(await canUpload("final",stageKey),false);
    assert.equal(await canUpload("milestone",stageKey),true);
    assert.equal(await canUpload("milestone"),false);
    assert.equal(await canUpload("wip",`${agreement}:2:1`),false);
    assert.equal(await run(artist,submit(1)),0);
    await stageFiles(1);
    await pg.exec(`insert into upload_intent(id,user_id,bucket,key,kind,order_id,content_type,bytes,created_at,expires_at)
      values ('old-preview','artist','private','old-preview','wip','job','image/webp',15,now()-interval '1 hour',now()+interval '1 hour')`);
    assert.equal((await q(sql`select ${fileWindow(order,"wip",{intent:"old-preview"})} as ok`))[0].ok,false);
    await pg.exec(`insert into media(id,owner_user_id,order_id,kind,access,pathname,url,content_type,status)
      values('loose','artist','job','milestone','private','loose','','image/png','orphan')`);
    assert.equal(await run(artist,submit(1)),0);
    await pg.exec("delete from media where id='loose'");
    assert.equal(await run(client,submit(1)),0);
    assert.equal(await run(artist,{...submit(1),files:["foreign"]}),0);
    assert.equal(await run(artist,submit(1)),1);
    const revise={...move("revise",2),reason:"Please fix"};
    assert.equal(await run(artist,revise),0);
    assert.equal(await run(client,revise),1);
    assert.equal(await canUpload("wip",stageKey),false);
    assert.equal(await canUpload("wip",`${agreement}:1:3`),true);
    assert.equal(await run(artist,submit(1,3)),0);
    await pg.exec("update media set created_at=clock_timestamp() where id='w1'");
    assert.equal(await run(artist,submit(1,3)),1);
    assert.equal(await run(client,{...revise,version:4}),0);
    assert.equal(await run(client,move("recall",4)),0);
    assert.equal(await run(artist,move("recall",4)),1);
    await pg.exec("update media set created_at=clock_timestamp() where id='w1'");
    assert.equal(await run(artist,submit(1,5)),1);
    const approve={...move("approve",6),preview:"w1"};
    for (const v of [artist,stranger]) assert.equal(await run(v,approve),0);
    assert.equal(await run(client,{...approve,preview:"old"}),0);
    assert.equal(await run(client,{...approve,version:2}),0);
    assert.equal(await run(client,approve),1);
    assert.equal(await canUpload("milestone",`${agreement}:1:7`),false);
    await assert.rejects(q(sql`update delivery set released_at=now() where id=${deliveryId(1)}`));
    assert.deepEqual(await download(1),[]);
  });
  await t.test("intermediate release survives rollback, never completes the job, void closes URL issuance",async () => {
    const release=move("release",7);
    assert.equal(await run(client,release),0);
    await pg.exec("begin");
    assert.equal(await run(artist,release),1);
    await pg.exec("rollback");
    assert.deepEqual(await download(1),[]);
    assert.equal(await run(artist,release),1);
    assert.equal(await run(artist,release),0);
    assert.equal((await download(1)).length,1);
    assert.deepEqual(await handovers(),[]);
    assert.deepEqual(await download(1,stranger),[]);
    assert.deepEqual(await q(sql`update "order" set status='completed' where id='job' returning id`),[]);
    await voidPay("deposit");
    assert.deepEqual(await download(1),[]);
    assert.equal(await run(artist,move("start",0,2)),0);
    await payment("replacement",50000);
    const { allocations } = await view();
    assert.deepEqual(allocations.deposit,allocations.replacement);
    assert.deepEqual((await view()).progress.map(row=>row.paid),[20000,30000,0]);
    assert.equal((await download(1)).length,1);
    await pg.exec("update creator_page set suspended_at=now()");
    assert.deepEqual(await download(1),[]);
    assert.equal(await run(artist,move("start",0,2)),0);
    await pg.exec("update creator_page set suspended_at=null");
  });
  await t.test("cancellation preserves prior handovers; external refunds are bounded and idempotent",async () => {
    const refund={action:"refund",reason:"Paid back externally",amountCents:15000,request:crypto.randomUUID()};
    assert.equal(await run(artist,refund),0);
    await pg.exec("begin");
    await pg.exec("insert into payment_record(id,order_id,amount_cents) values('waiting','job',5000)");
    assert.deepEqual(await q(sql`update "order" set status='cancelled' where id='job' returning id`),[]);
    await pg.exec("update payment_record set rejected_at=now() where id='waiting'");
    await pg.exec(`update "order" set status='cancelled' where id='job'`);
    assert.equal(await run(client,refund),0);
    assert.equal(await run(artist,refund),1);
    assert.equal(await run(artist,refund),0);
    assert.equal(await run(artist,{...refund,request:crypto.randomUUID(),amountCents:35100}),0);
    assert.equal(await run(artist,move("start",0,2)),0);
    assert.equal(total((await view()).refunds),15000);
    assert.equal((await download(1)).length,1);
    assert.deepEqual((await view()).progress.map(r=>r.paid),[20000,30000,0]);
    await pg.exec("rollback");
    assert.deepEqual((await view()).refunds,[]);
  });
  await t.test("accepting a new revision keeps old evidence and fixed deposit; only last paid release delivers",async () => {
    const changed=stages.map((s,i)=>i===2?{...s,amountCents:52000,day:9}:s);
    assert.equal(await run(artist,{action:"propose",stages:changed}),0);
    await pg.exec("update capability_rollout set status='beta'");
    assert.equal(await run(artist,{action:"propose",stages:changed}),1);
    const proposal=(await view()).proposal!.id;
    assert.equal(await run(artist,{action:"accept",proposal}),0);
    assert.equal(await run(client,{action:"accept",proposal}),1);
    const plan=await view();
    assert.equal(total(plan.history[0].stages),100000);
    assert.equal(total(plan.current.stages),102000);
    assert.equal(await run(artist,move("start",0,2)),0);
    for (const n of [2,3]) {
      const act=(v:typeof artist, x:Record<string,unknown>)=>run(v,{...x,agreement:proposal});
      assert.equal(await act(artist,move("start",0,n)),1);
      await stageFiles(n);
      assert.equal(await act(artist,submit(n)),1);
      assert.equal(await act(client,{...move("approve",2,n),preview:`w${n}`}),1);
      if (n===3) {
        assert.equal(await act(artist,move("release",3,n)),0);
        assert.equal(dueForStages(await view(),50000,50000),52000);
        assert.equal(await canReport(3,52000),false);
        assert.equal(await canReport(2,52000,proposal),false);
        assert.equal(await canReport(3,52000,proposal),true);
        await payment("last",52000);
        assert.deepEqual(await handovers(),[]);
      }
      assert.equal(await act(artist,move("release",3,n)),1);
      assert.equal((await download(n)).length,1);
      assert.equal((await q(sql`select status from "order" where id='job'`))[0].status,n===2?"in_progress":"delivered");
    }
    assert.deepEqual(await handovers(),[{id:deliveryId(3)}]);
    await voidPay("replacement");
    assert.deepEqual(await download(3),[]);
    assert.deepEqual((await view()).progress.map(r=>r.paid),[0,0,52000]);
    const controls=milestonePanels(await view(),{depositCents:50000,totalCents:102000,amountPaidCents:52000,
      deliveries:[1,2,3].map(i=>({id:deliveryId(i),mediaIds:[`f${i}`]}))});
    assert.deepEqual(controls?.delivery.locked,["f1","f2","f3"]);
    assert.equal(controls?.payment.target,1);
    assert.equal(controls?.payment.due,20000);
    await payment("repair",50000);
    assert.equal((await download(3)).length,1);
    assert.equal((await q(sql`update "order" set status='completed' where id='job' returning id`)).length,1);
  });
  await t.test("no-deposit clocks start on consent; overdue work never advances from silence", async () => {
    await pg.exec(`insert into "order"(id,code,creator_page_id,client_user_id,status)
      values('clock','ABCDEF27','shop','client','quoted')`);
    await create("clock","mil_clock",0);
    assert.equal((await q(consentSql(client,"clock","mil_clock"))).length,1);
    assert.deepEqual(await q(sql`select o.deposit_met_at=a.decided_at and o.due_at=a.decided_at+interval '168 hours' as ok
      from "order" o join milestone_agreement_version a on o.id=a.order_id where o.id='clock'`),[{ok:true}]);
    await pg.exec(`update "order" set deposit_met_at=now()-interval '2 days' where id='clock'`);
    const clock = (await q<View>(viewSql("clock",client.userId)))[0].plan!;
    assert.deepEqual(clock.progress.map(p=>[p.phase,p.overdue]),[["waiting",true],["waiting",false],["waiting",false]]);
    assert.equal(dueForStages(clock,0,0),0);
    assert.deepEqual(await q(sql`update "order" set status='completed' where id='clock' returning id`),[]);
  });
  await t.test("random partitions and corrections conserve every verified unit without redistributing unaffected receipts", async () => {
    let seed=367;
    const draw=(bound:number)=> (seed=(seed*16807)%2147483647)%bound;
    const target="cash";
    await pg.exec(`insert into "order"(id,code,creator_page_id,client_user_id,status) values('cash','ABCDEF26','shop','client','quoted')`);
    await create(target,"mil_cash",0);
    await q(consentSql(client,target,"mil_cash"));
    const live = new Map<string,number>();
    let paid=0;
    for (let i=0;i<90;i++) {
      if (paid===100000 || (paid && draw(3)===0)) {
        const id=[...live.keys()][draw(live.size)];
        await voidPay(id,target);
        paid-=live.get(id)!;live.delete(id);
      } else {
        const cents=(1+draw((100000-paid)/100))*100;
        await payment(`cash-${i}`,cents,target);
        paid+=cents; live.set(`cash-${i}`,cents);
      }
      const b=await q<{amount:number;paid:number}>(sql`select amount,paid from milestone_balance where order_id=${target}`);
      assert.equal(b.reduce((sum,r)=>sum+r.paid,0),paid);
      assert.ok(b.every(r=>r.paid>=0 && r.paid<=r.amount));
      assert.deepEqual(await q(sql`select p.id from payment_record p left join payment_allocation a on a.payment_id=p.id
        where p.order_id=${target} group by p.id having coalesce(sum(a.amount_cents),0)<>p.amount_cents`),[]);
    }
  });
});
