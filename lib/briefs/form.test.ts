import assert from "node:assert/strict";
import { test } from "node:test";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { checkSubmission, DraftSchema, FieldSchema, FormSchema, LEGACY_VERSION, PRESETS, WireAnswers, answerEntries, isPresetForm, legacyBrief,
  presetForm, publicBrief, reconcileBrief, validateAnswers, type BriefField } from "./form";
import { briefAccess, mayUseForm, type BriefShop } from "./policy";

const en = getDictionary("en"), th = getDictionary("th");
const choices = [{id:"o_warm",label:"Warm"}, {id:"o_cool",label:"Cool"}];
function custom(id: string, kind: BriefField["kind"], required = false): BriefField {
  return { id, kind, label:id, help:"", required, options: kind==="multi" || kind==="single" ? choices : [] };
}
const fields = [custom("f_title","short",true),custom("f_notes","long"),custom("f_look","single"),custom("f_palette","multi"),custom("f_ref","url")];

test("legacy keeps the original IDs, labels and language; presets are distinct and only labels can be edited on Free", () => {
  for (const dict of [en,th]) {
    const legacy = legacyBrief(dict);
    assert.equal(legacy.versionId, LEGACY_VERSION);
    assert.deepEqual(legacy.fields.map(f=>f.label), [dict.brief.detail,dict.brief.character,dict.brief.mood,dict.brief.avoid]);
    assert.ok(validateAnswers(legacy,[{key:"detail",value:"a"}, {key:"character",value:"b".repeat(4000)}]).valid);
  }
  const shapes = PRESETS.map(p=>presetForm(p));
  assert.equal(new Set(shapes.map(s=>s.fields.map(f=>f.id).join("/"))).size,3);
  for (const shape of shapes) {
    assert.ok(FormSchema.safeParse(shape).success && isPresetForm(shape));
    const fields = shape.fields.map(f=>({...f,label:"From the artist"}));
    assert.ok(isPresetForm({...shape,fields}));
    assert.ok(!isPresetForm({...shape,fields:fields.toReversed()}));
    assert.ok(!isPresetForm({...shape,fields:fields.map(f=>({...f,help:"Custom guidance"}))}));
  }
});
test("an incomplete bounded draft can be saved, but invalid choices, IDs and oversized definitions cannot be published", () => {
  const form = {preset:"general",fields:[{...fields[2],label:"", options:[]}]};
  assert.equal(DraftSchema.safeParse(form).success,true);
  assert.equal(FormSchema.safeParse(form).success,false);
  for(const field of [{...fields[0],id:"constructor"}, {...fields[1],html:"extra"}, {...fields[3],options:[choices[0],choices[0]]},
    {...fields[3],options:[choices[0],{id:"o_next",label:" Warm "}]}, {...fields[0],label:"a".repeat(121)}]) {
    assert.equal(FieldSchema.safeParse(field).success,false);
  }
  assert.ok(!DraftSchema.safeParse({preset:"general",fields:[fields[0],fields[0]]}).success);
  assert.ok(!FormSchema.safeParse({preset:"general",fields:Array.from({length:21},(_,i)=>custom(`f_${i}`,"short"))}).success);
  const options = Array.from({length:20},(_,i)=>({id:`o_${i}`,label:`${i}${"ก".repeat(98)}`}));
  assert.ok(!FormSchema.safeParse({preset:"general",fields:Array.from({length:20},(_,i)=>({...custom(`f_${i}`,"multi"),options}))}).success);
});
test("validate with the published schema: types, duplicates, limits, HTTP(S), required and authoritative labels", () => {
  const shown = publicBrief("v1",fields,en);
  const values = {f_title:"  A poster ",f_notes:"with a border",f_look:"o_warm", f_palette:["o_cool","o_warm"],f_ref:"https://example.invalid/art"};
  const checked = validateAnswers(shown, WireAnswers.parse(answerEntries(values).map(a=>({...a,label:"wrong label"}))));
  assert.ok(checked.valid);
  assert.deepEqual(checked.rows.map(x=>x.value), ["A poster","with a border","Warm",["Cool","Warm"],"https://example.invalid/art"]);
  assert.deepEqual(checked.rows.map(x=>x.label),fields.map(f=>f.label));
  for (const [id,value] of Object.entries({f_title:"  ", f_look:"Warm", f_palette:["o_cool","o_cool"], f_ref:"file:///image", f_other:"other"})) {
    assert.equal(validateAnswers(shown, answerEntries({...values,[id]:value})).valid,false,id);
  }
  for (const [key,value] of [["f_title",["wrong"]],["f_notes",[]],["f_palette","o_warm"],["f_look",["o_cool"]],["f_ref","/local"],["f_title","x".repeat(501)]] as const) {
    assert.ok(!validateAnswers(shown,[{key:"f_title",value:"A"}, {key,value:typeof value==="string"?value:[...value]}]).valid);
  }
  assert.ok(!validateAnswers(shown,[...answerEntries(values),{key:"f_ref",value:"https://example.invalid/other"}]).valid);
  const many=publicBrief("v2",Array.from({length:5},(_,i)=>custom(`f_${i}`,"long")),en);
  assert.equal(validateAnswers(many,many.fields.map(f=>({key:f.id,value:"x".repeat(4000)}))).issues._form,"tooLong");
  assert.ok(validateAnswers(many,[]).valid);
});
test("another service's version, an old version and an unversioned legacy tab cannot create against the current schema", () => {
  const active=publicBrief("published-A",fields,en), entries=[{key:"f_title",value:"A poster"}];
  for(const id of ["published-B","superseded-A",LEGACY_VERSION]) {
    assert.deepEqual(checkSubmission(active,id,entries),{ok:false,error:"brief_changed",brief:active});
  }
  assert.ok(checkSubmission(active,"published-A",entries).ok);
  const invalid=checkSubmission(active,"published-A",[{key:"detail",value:"not part of A"}]);
  assert.ok(!invalid.ok && invalid.error==="brief_invalid" && invalid.issues._form);
});
test("on form change only stable compatible IDs carry over; removed options/questions retain the old human-readable answer", () => {
  const old=publicBrief("v1",fields,en), next=publicBrief("v2",[
    {...fields[3],options:[choices[0],{id:"o_new",label:"Cool"}]}, {...fields[0],label:"New title"},
    {...fields[1],id:"f_replacement"}, {...fields[4],kind:"single",options:choices}],en);
  const result=reconcileBrief(old,next,{f_title:"My sketch",f_notes:"Keep this",f_palette:["o_warm","o_cool"],f_ref:"https://example.invalid"});
  assert.deepEqual(result.kept,{f_title:"My sketch",f_palette:["o_warm"]});
  assert.ok(result.changes.some(c=>c.kind==="removed"&&c.previous==="Keep this"));
  assert.ok(result.changes.some(c=>c.kind==="added"&&c.label==="f_notes"));
  assert.ok(result.changes.some(c=>Array.isArray(c.previous)&&c.previous.includes("Cool")));
});
test("pilot, actual plan, expiry and suspensions gate authoring and new intake independently of other features", () => {
  const shop: BriefShop={userId:"a",ownerUserId:"a",creatorPageId:"pa",isDemo:false,userSuspended:false,shopSuspended:false,plan:"pro",
    planUntil:null,inInternalCohort:false,inBetaCohort:false,rollouts:{custom_brief:{status:"beta",cohort:"beta"}}};
  const now=new Date("2026-12-01");
  assert.equal(briefAccess(shop,"production",now,false),"custom");
  for (const change of [{plan:"free"},{planUntil:now}]) {
    assert.equal(briefAccess({...shop,...change},"production",now,false),"preset");
    assert.equal(briefAccess({...shop,...change},"production",now,true),"custom");
  }
  for (const change of [{userId:"other"},{isDemo:true},{shopSuspended:true},{userSuspended:true},{rollouts:{themes:{status:"beta",cohort:"beta"}}},
    {rollouts:{custom_brief:{status:"paused",cohort:"beta"}}},{rollouts:{custom_brief:{status:"beta",cohort:"revoked"}}}]) {
    assert.equal(briefAccess({...shop,...change},"production",now,true),"off");
  }
  assert.ok(mayUseForm("preset",presetForm("emote")));
  assert.ok(!mayUseForm("preset",{preset:"emote",fields}));
  assert.ok(!mayUseForm("off",presetForm("general")));
});
