const test = require("node:test");
const assert = require("node:assert/strict");
let search;
test("opportunity discovery search and filters", async (t) => {
  search = await import("../public/opportunity-search.mjs");
  const { canonicalPlatform, opportunityMatchesPlatform, opportunityMatchesSkill, discoverySearchScore } = search;
  const iitr = { title:"IIT Roorkee Hackathon", organizer:"IIT Roorkee", description:"Build AI solutions", sourceName:"Unstop", sourceUrl:"https://unstop.com/hackathons/1", country:"India", skills:["Artificial Intelligence"] };
  await t.test("canonical platform aliases include provider hostnames",()=>{
    assert.equal(canonicalPlatform("Unstop.com"),"unstop");
    assert.equal(canonicalPlatform("https://www.devfolio.io/hackathons"),"devfolio");
    assert.equal(canonicalPlatform("Major League Hacking"),"mlh");
    assert.equal(canonicalPlatform("MLH"),"mlh");
  });
  await t.test("platform matching uses source metadata and provider URLs",()=>{
    assert.equal(opportunityMatchesPlatform(iitr,"Unstop"),true);
    assert.equal(opportunityMatchesPlatform({sourceUrl:"https://devpost.com/hackathons/example"},"Devpost"),true);
    assert.equal(opportunityMatchesPlatform({organizer:"Unstop Campus Ambassador",sourceName:"University"},"Unstop"),false);
  });
  await t.test("spelling correction and institution abbreviation find IIT Roorkee",()=>{
    assert.ok(discoverySearchScore(iitr,"iit roorkee hackthon")>0);
    assert.ok(discoverySearchScore(iitr,"IITR hackathon")>0);
  });
  await t.test("AI, Web3 and internship-related searches expand intentionally",()=>{
    assert.ok(discoverySearchScore({title:"Generative AI Agent Challenge",description:"LLM build competition"},"AI hackathon")>0);
    assert.ok(discoverySearchScore({title:"Ethereum Smart Contract Coding Challenge"},"web3 coding competition")>0);
    assert.ok(discoverySearchScore({title:"Free AI Internship for Students"},"free AI internship for students")>0);
  });
  await t.test("unrelated events are not treated as search matches",()=>{
    assert.equal(discoverySearchScore({title:"Campus Music Festival"},"IITR hackathon"),0);
  });
  await t.test("skill filters include relevant technology synonyms",()=>{
    assert.equal(opportunityMatchesSkill({title:"LLM Agent Build Challenge"},"Artificial Intelligence"),true);
    assert.equal(opportunityMatchesSkill({title:"Ethereum Smart Contract Challenge"},"Blockchain"),true);
    assert.equal(opportunityMatchesSkill({title:"Classical music recital"},"Blockchain"),false);
  });
});
