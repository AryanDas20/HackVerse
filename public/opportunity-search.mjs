const PLATFORM_ALIASES = {
  unstop: ["unstop", "unstop.com"],
  devfolio: ["devfolio", "devfolio.io"],
  devpost: ["devpost", "devpost.com"],
  mlh: ["mlh", "major league hacking", "mlh.io"],
  hackerearth: ["hackerearth", "hacker earth", "hackerearth.com"],
  dorahacks: ["dorahacks", "dora hacks", "dorahacks.io"],
  ethglobal: ["ethglobal", "eth global", "ethglobal.com"],
  hack2skill: ["hack2skill", "hack 2 skill", "hack2skill.com"]
};
const SYNONYMS = {
  ai: ["artificial intelligence", "generative ai", "llm", "large language model", "ai agent"],
  "artificial intelligence": ["ai", "machine learning", "generative ai", "llm"],
  ml: ["machine learning"],
  "machine learning": ["ml", "artificial intelligence", "deep learning"],
  web3: ["blockchain", "ethereum", "smart contract", "decentralized application", "dapp"],
  blockchain: ["web3", "ethereum", "smart contract", "dapp"],
  hackathon: ["hackthon", "buildathon", "coding challenge", "innovation challenge"],
  internship: ["intern", "trainee"],
  online: ["remote", "virtual"],
  iitr: ["iit roorkee", "indian institute of technology roorkee"],
  "iit roorkee": ["iitr", "indian institute of technology roorkee"],
  cybersecurity: ["cyber security", "infosec", "ctf"],
  "web development": ["frontend", "backend", "full stack", "web app"]
};
const SPELLINGS = { hackthon: "hackathon", hackaton: "hackathon", hackathone: "hackathon", intrest: "interest", intership: "internship", maching: "machine" };
export function normalizeDiscoveryText(value) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
}
function hostOf(value) {
  try { return new URL(/^https?:\/\//i.test(String(value)) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}
export function canonicalPlatform(value) {
  const normalized = normalizeDiscoveryText(value).replace(/\s+/g, "");
  const host = hostOf(value);
  for (const [key, aliases] of Object.entries(PLATFORM_ALIASES)) {
    if (aliases.some(alias => {
      const a = normalizeDiscoveryText(alias).replace(/\s+/g, "");
      return normalized === a || host === alias.replace(/^https?:\/\//, "").replace(/^www\./, "") ||
        (host && host.endsWith(`.${alias.replace(/^https?:\/\//, "").replace(/^www\./, "")}`));
    })) return key;
  }
  return normalized;
}
export function opportunityMatchesPlatform(event, platform) {
  const wanted = canonicalPlatform(platform);
  const values = [event?.sourceName, event?.sourcePlatform, event?.sourceUrl, event?.officialEventUrl,
    event?.officialRegistrationUrl, event?.provider, event?.sourceHost, event?.sourceId].filter(Boolean);
  return values.some(value => canonicalPlatform(value) === wanted);
}
function expandToken(token) {
  const corrected = SPELLINGS[token] || token;
  return [corrected, ...(SYNONYMS[corrected] || [])];
}
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  let prev = Array.from({length:b.length+1},(_,i)=>i);
  for (let i=1;i<=a.length;i++) {
    const row=[i];
    for(let j=1;j<=b.length;j++) row[j]=Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
    prev=row;
  }
  return prev[b.length];
}
export function discoverySearchScore(event, query) {
  const q = normalizeDiscoveryText(query);
  if (!q) return 1;
  const fields = {
    title: [event?.title], institution: [event?.organizer,event?.institution,event?.university],
    keywords: [event?.summary,event?.description,event?.technologies,event?.skills,event?.tracks,event?.tags,event?.eligibility],
    metadata: [event?.sourceName,event?.sourcePlatform,event?.sourceUrl,event?.country,event?.city,event?.region,event?.category,event?.type]
  };
  const values = Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,normalizeDiscoveryText(v.flat(Infinity).filter(Boolean).join(" "))]));
  if (values.title === q) return 1000;
  if (values.title.includes(q)) return 850;
  if (values.institution.includes(q)) return 800;
  const tokens = q.split(" ").map(t=>SPELLINGS[t]||t);
  const expanded = tokens.map(expandToken);
  let score=0, matched=0;
  for (const group of expanded) {
    let best=0;
    for(const [field,weight] of [["title",12],["institution",11],["keywords",8],["metadata",4]]) {
      const words=values[field].split(" ");
      for(const term of group) {
        if(values[field].includes(term)) best=Math.max(best,weight + (field==="title"?3:0));
        else if(term.length>=5 && words.some(word=>editDistance(term,word)<=1)) best=Math.max(best,weight-2);
      }
    }
    if(best){matched++;score+=best;}
  }
  if(!matched) return 0;
  const coverage=matched/tokens.length;
  if(coverage<0.5) return 0;
  return score*coverage;
}
export function opportunityMatchesSkill(event, skill) {
  const q=normalizeDiscoveryText(skill);
  if(!q) return true;
  const synonyms=SYNONYMS[q]||[];
  const text=normalizeDiscoveryText([
    event?.title,event?.summary,event?.description,event?.organizer,event?.institution,
    event?.technologies,event?.skills,event?.tracks,event?.tags,event?.category
  ].flat(Infinity).filter(Boolean).join(" "));
  return [q,...synonyms].some(term=>text.includes(normalizeDiscoveryText(term)));
}
