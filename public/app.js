import {
  auth, db, functions, supabaseClient, GoogleAuthProvider, signInWithPopup, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, sendPasswordResetEmail, signOut, onAuthStateChanged,
  sendEmailVerification, reload, updateProfile as updateAuthProfile,
  getDoc, getDocs, getAllDocs, getCurrentUser, collection, doc, query, where, orderBy, startAt, endAt, startAfter, limit,
  serverTimestamp, addDoc, setDoc, deleteDoc, onSnapshot, updateDoc, runTransaction, writeBatch, httpsCallable
} from './data-layer.js';
import { supabaseConfig } from './supabase-config.js';
import { evaluateProfilePublication } from "./profile-policy.mjs";
import { canonicalPlatform, opportunityMatchesPlatform, opportunityMatchesSkill, discoverySearchScore } from "./opportunity-search.mjs";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const CONFIGURED = Boolean(supabaseConfig.url && !String(supabaseConfig.url).startsWith("YOUR_") && supabaseConfig.anonKey && !String(supabaseConfig.anonKey).startsWith("YOUR_"));
let pitchArenaModulePromise = null;
async function loadPitchArena() {
  if (!pitchArenaModulePromise) {
    const cssPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('link[data-pitch-arena-styles]');
      if (existing) { resolve(); return; }
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = new URL("./pitch-arena.css", import.meta.url).href;
      link.dataset.pitchArenaStyles = "true";
      link.onload = resolve;
      link.onerror = () => { link.remove(); reject(new Error("AI Pitch Arena styles could not be loaded.")); };
      document.head.append(link);
    });
    pitchArenaModulePromise = Promise.all([cssPromise, import("./pitch-arena.js")]).catch(error => {
      pitchArenaModulePromise = null;
      throw error;
    });
  }
  try {
    await pitchArenaModulePromise;
    window.dispatchEvent(new CustomEvent("hackverse:pitch-arena:route"));
  } catch (error) {
    console.error("AI Pitch Arena could not be loaded", error);
    toast("AI Pitch Arena could not be loaded. Check your connection and try again.");
  }
}
let currentUser = null, authMode = "signin", isAdminUser = false;
let privateProfile = null, publicProfile = null, events = [], savedIds = new Set(), people = [], peopleDirectoryRows = [];
let activeConversationId = null, activeConversation = null, stopConversationListener = null, stopMessageListener = null, chatReturnRoute = null;
let stopInboxListener = null, profileIsMandatory = false, selectedMember = null, peopleSearchTimer = null;
let peopleCursor = null, peopleHasMore = false, peopleLoading = false, peopleSearchKey = "", peopleSearchRequest = 0;
let allEventsVisible = 24, currentConversations = [], currentMessages = [], selectedGroupMembers = new Map(), matchedTeamCandidates = [];
let stopTypingListener = null, typingStopTimer = null, voiceRecorder = null, voiceChunks = [], activeChatFilter = "all", replyingToMessageId = null, aiAvailableBuilders = [], isSendingChatMessage = false;
let aiMode = "chat", activeAiConversationId = null, activeAiConversationMode = "chat", currentAiMessages = [], pendingAiActions = [], isAiSending = false, pendingAiUserMessage = "", aiAvailableBuilderUids = [];
let emailVerificationGuard = false, pendingChatFile = null;
let builderPosts = [], builderPostVotes = [], builderPostReposts = [], builderPostComments = [], builderPostSaves = [], builderFollows = [], hackathonHistory = [];
let builderFeedFilter = "latest", feedLoadInProgress = false, lastBuilderFeedLoadedAt = 0;
let builderCommentsLoading = new Set(), builderCommentsLoaded = new Set(), pendingBuilderVotes = new Set();
let profileStats = null, profileStatsLoading = false, profileNudgeTimer = null;
let pendingAudioObjectUrl = "", pendingAudioObjectFile = null;
let socialFeedType = "explore", socialFeedCursor = null, socialFeedLoading = false, publicProfilePageData = null, publicProfileTab = "posts", publicProfileTabCursor = null, publicProfileTabLoading = false;
let voterModalPostId = null, voterModalType = "upvote", voterModalRows = [], voterModalOffset = 0, voterModalHasMore = false, voterModalLoading = false, voterModalHiddenCount = 0, voterModalError = "", voterModalReturnFocus = null, voterModalRequestId = 0;
let lastChatAttachmentHydratedAt = 0, lastOpportunityRefreshAt = 0, eventsLoadInProgress = false;
let opportunityHasMore = false, opportunityIndexReady = false;
let exploreLoadingMode = "idle";
let exploreArtworkTimer = null, exploreArtworkIndex = 0;
let exploreProgressStartedAt = 0, exploreLastPercent = 0;
let exploreProgressSnapshot = { loaded: 0, total: null, meta: {} };
const OPPORTUNITY_BATCH_SIZE = 24;
let dialogResolver = null;

const esc = (value = "") => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const listFrom = value => String(value || "").split(",").map(x => x.trim()).filter(Boolean).slice(0, 30);
const normalizedList = value => listFrom(value).map(x => x.toLowerCase()).filter((x, i, a) => a.indexOf(x) === i);
const validUrl = value => { if (!value) return ""; try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol) ? u.href : ""; } catch { return ""; } };

const APP_ROUTE_NAMES = new Set(["home", "news", "posts", "feed", "opportunities", "people", "messages", "leaderboard", "aiwish", "profile", "saved", "reports", "notifications", "settings", "career", "pitch-arena"]);
function routePath(route) {
  const value = String(route || "home").trim();
  if (value === "/" || value === "home") return "/";
  if (value.startsWith("/")) return value;
  return `/${value}`;
}
function currentRouteName() {
  const path = location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return "home";
  if (/^\/@[A-Za-z0-9_]{3,24}$/i.test(path)) return "public-profile";
  if (/^\/post\/[0-9a-f-]{36}$/i.test(path)) return "post-detail";
  const route = decodeURIComponent(path.slice(1)).toLowerCase();
  return APP_ROUTE_NAMES.has(route) ? route : "home";
}
function isAppRoutePath(pathname) {
  const path = String(pathname || "/").replace(/\/+$/, "") || "/";
  if (path === "/" || /^\/@[A-Za-z0-9_]{3,24}$/i.test(path) || /^\/post\/[0-9a-f-]{36}$/i.test(path)) return true;
  return APP_ROUTE_NAMES.has(decodeURIComponent(path.slice(1)).toLowerCase());
}
let hasInAppHistory = false;
function navigateToRoute(route, { replace = false } = {}) {
  const path = routePath(route);
  const method = replace ? "replaceState" : "pushState";
  if (location.pathname !== path || location.search || location.hash) { history[method]({}, "", path); if (!replace) hasInAppHistory = true; }
  handleRoute({ force: true });
}
function goBackOr(fallback) {
  if (hasInAppHistory && history.length > 1) history.back();
  else navigateToRoute(fallback);
}
// Older links and bookmarks used hash URLs such as "/#/posts" or "#post/<id>".
// Convert them once to clean path URLs. Auth callback fragments (#access_token=…) are left alone.
function migrateLegacyHashUrl() {
  const raw = location.hash;
  if (!raw || raw === "#") return;
  const legacy = raw.replace(/^#!?\/?/, "");
  const [pathPart, query = ""] = legacy.split("?");
  const clean = pathPart.replace(/\/+$/, "");
  const known = /^@[A-Za-z0-9_]{3,24}$/.test(clean) || /^post\/[0-9a-f-]{36}$/i.test(clean) || APP_ROUTE_NAMES.has(clean.toLowerCase());
  if (!known) { if (!/[=&]/.test(raw)) history.replaceState({}, "", location.pathname + location.search); return; }
  history.replaceState({}, "", `/${clean}${query ? `?${query}` : ""}`);
}
migrateLegacyHashUrl();

const initials = name => String(name || "HV").trim().split(/\s+/).slice(0, 2).map(x => x[0] || "").join("").toUpperCase() || "HV";
const toast = message => { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove("show"), 3000); };
const showModal = id => { const el = document.getElementById(id); if (el) el.hidden = false; };
const hideModal = id => { const el = document.getElementById(id); if (el) el.hidden = true; };
function chooseInApp(title, message, choices = [{value:"cancel",label:"Cancel",variant:"outline"}], inputConfig = null) {
  const modal=$("#appDialog"); if(!modal) return Promise.resolve(null);
  if(dialogResolver) dialogResolver(null);
  $("#appDialogTitle").textContent=title; $("#appDialogMessage").textContent=message;
  $("#appDialogInputWrap").hidden=!inputConfig;
  if(inputConfig){$("#appDialogInputLabel").textContent=inputConfig.label||"Your answer";$("#appDialogInput").value=inputConfig.value||"";}
  const actions=$("#appDialogActions"); actions.innerHTML="";
  choices.forEach(choice=>{const button=document.createElement("button");button.type="button";button.className=`btn ${choice.variant==="danger"?"btn-danger":choice.variant==="primary"?"btn-primary":"btn-outline"}`;button.textContent=choice.label;button.addEventListener("click",()=>{modal.hidden=true;const resolve=dialogResolver;dialogResolver=null;resolve?.(choice.value);},{once:true});actions.append(button);});
  modal.hidden=false;
  return new Promise(resolve=>{dialogResolver=resolve;});
}
async function promptInApp(title, message, initialValue="", inputLabel="Your answer") {
  const choice=await chooseInApp(title,message,[{value:"cancel",label:"Cancel",variant:"outline"},{value:"save",label:"Continue",variant:"primary"}],{value:initialValue,label:inputLabel});
  const value=$("#appDialogInput")?.value||"";
  return choice==="save"?value:null;
}

function confirmInApp(message,title="Are you sure?") {
  return chooseInApp(title,message,[{value:false,label:"Cancel",variant:"outline"},{value:true,label:"Continue",variant:"danger"}]);
}
function closeInAppDialog(){const modal=$("#appDialog");if(modal)modal.hidden=true;const resolve=dialogResolver;dialogResolver=null;resolve?.(null);}

const requireAccount = () => { if (!currentUser) { openAuth(); toast("Sign in to use this feature."); return false; } if (!db) { toast("Connect Supabase before using account features."); return false; } return true; };
const tsMillis = value => value?.toMillis ? value.toMillis() : value?.seconds ? value.seconds * 1000 : (value ? new Date(value).getTime() : 0);
const friendlyError = error => {
  const code = error?.code || "";
  const map = {
    "auth/email-already-in-use": "An account already exists with this email.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/weak-password": "Use a password with at least 8 characters.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/too-many-requests": "Too many attempts. Wait a while and try again.",
    "auth/popup-closed-by-user": "The Google sign-in window was closed.",
    "auth/unauthorized-domain": "Add this domain in Supabase Authentication → URL Configuration → Redirect URLs and Google Cloud OAuth authorized redirect URIs.",
    "invalid_credentials": "Email or password is incorrect. For Google, use Continue with Google.",
    "email_not_confirmed": "Verify your email address before signing in. Check your inbox and Spam folder.",
    "user_already_exists": "An account already exists with this email. Try signing in instead.",
    "otp_expired": "That sign-in link has expired. Request a fresh link and try again.",
    "permission-denied": "Supabase denied this action. Check that the latest Supabase database rules are deployed.",
    "USERNAME_TAKEN": "That username is already taken. Choose another one."
  };
  if (error?.message === "USERNAME_TAKEN") return map.USERNAME_TAKEN;
  return map[code] || error?.message || "Something went wrong. Check your Supabase setup and try again.";
};

async function socialRequest(action, payload = {}) {
  if (!currentUser) throw new Error("Sign in to continue.");
  const token = await currentUser.getIdToken();
  const response = await fetch("/api/social-v13", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...payload })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Community request failed (${response.status}).`);
  return data;
}
function navigateToProfile(username) {
  const clean = String(username || "").replace(/^@/, "").trim();
  if (!/^[A-Za-z0-9_]{3,24}$/.test(clean)) { toast("This builder does not have a valid public username yet."); return; }
  navigateToRoute(`/@${encodeURIComponent(clean)}`);
}
function socialTime(value) {
  const date = value ? new Date(value) : new Date();
  if (!Number.isFinite(date.getTime())) return "Recently";
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
function profileAvatarUrl(profile, fallback = "") {
  if (!profile) return validUrl(fallback);
  // Any social/chat/search projection for the signed-in member must resolve
  // through the same canonical publicProfiles record as the account screen.
  const isCurrentMember = currentUser && (profile.uid === currentUser.uid || profile.id === currentUser.uid);
  if (isCurrentMember && publicProfile && profile !== publicProfile) return profileAvatarUrl(publicProfile);
  // A deliberately-cleared camelCase value is authoritative; do not fall back
  // to a stale snake_case/Google photo from an older profile projection.
  const ownCamelValue = Object.prototype.hasOwnProperty.call(profile, "avatarUrl");
  // If the canonical profile explicitly stores an empty avatar, that is a real
  // removal. Never resurrect an older Auth/provider photo in another surface.
  if (ownCamelValue) return validUrl(profile.avatarUrl);
  const candidate = profile.avatar_url ?? profile.photoURL ?? profile.photoUrl ?? profile.photo_url ?? profile.user_metadata?.avatar_url;
  return validUrl(candidate) || validUrl(fallback) || (isCurrentMember ? validUrl(currentUser.photoURL) : "");
}
function socialAvatar(profile, size = "") {
  const isCurrentMember = currentUser && (profile?.id === currentUser.uid || profile?.uid === currentUser.uid);
  const src = isCurrentMember ? profileAvatarUrl(publicProfile, currentUser.photoURL) : profileAvatarUrl(profile);
  const label = profile?.display_name || profile?.displayName || profile?.username;
  return `<span class="social-avatar ${size}">${src ? `<img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : esc(initials(label))}</span>`;
}
function socialAvatarLink(profile, size = "") {
  const username = String(profile?.username || "");
  if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) return socialAvatar(profile, size);
  const label = profile?.display_name || profile?.displayName || username;
  return `<button type="button" class="social-avatar-profile" data-social-profile="${esc(username)}" aria-label="Open ${esc(label)} profile">${socialAvatar(profile, size)}</button>`;
}
function shareCanvasText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 4) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  let line = "", lines = [];
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = word; }
    else line = test;
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    let last = lines[maxLines - 1];
    while (ctx.measureText(`${last}…`).width > maxWidth && last.length) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.trimEnd()}…`;
  }
  lines.forEach((value, index) => ctx.fillText(value, x, y + index * lineHeight));
  return lines.length;
}
async function loadKyzeptShareLogo() {
  return new Promise(resolve => {
    const logo = new Image();
    logo.onload = () => resolve(logo);
    logo.onerror = () => resolve(null);
    logo.src = "/kyzept-ai-logo-white.png";
  });
}
async function makeShareCardBlob(item) {
  const logo = await loadKyzeptShareLogo();
  return new Promise((resolve, reject) => {
    try {
      const canvas = document.createElement("canvas"); canvas.width = 1080; canvas.height = 1080;
      const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Canvas is unavailable.");
      const gradient = ctx.createLinearGradient(0, 0, 1080, 1080);
      gradient.addColorStop(0, "#101b25"); gradient.addColorStop(.52, "#20233b"); gradient.addColorStop(1, "#102e2a");
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, 1080, 1080);
      const glow = ctx.createRadialGradient(830, 190, 20, 830, 190, 540);
      glow.addColorStop(0, "rgba(113,235,180,.34)"); glow.addColorStop(1, "rgba(113,235,180,0)");
      ctx.fillStyle = glow; ctx.fillRect(0, 0, 1080, 1080);
      const rounded = (x,y,w,h,r) => { ctx.beginPath(); ctx.moveTo(x+r,y); ctx.arcTo(x+w,y,x+w,y+h,r); ctx.arcTo(x+w,y+h,x,y+h,r); ctx.arcTo(x,y+h,x,y,r); ctx.arcTo(x,y,x+w,y,r); ctx.closePath(); };
      ctx.fillStyle = "rgba(255,255,255,.065)"; rounded(54, 54, 972, 972, 44); ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.16)"; ctx.lineWidth = 2; rounded(54, 54, 972, 972, 44); ctx.stroke();
      if (logo) {
        const ratio = Math.min(250 / logo.width, 54 / logo.height);
        ctx.drawImage(logo, 104, 92, logo.width * ratio, logo.height * ratio);
      } else {
        ctx.fillStyle = "#ffffff"; ctx.font = "800 30px Arial, sans-serif"; ctx.fillText("KYZEPT.AI", 104, 130);
      }
      ctx.fillStyle = "rgba(255,255,255,.67)"; ctx.font = "700 18px Arial, sans-serif"; ctx.fillText("HACKTHETA  /  DISCOVER · CONNECT · BUILD", 104, 182);
      const type = String(item.type || "update").replace(/-/g, " ").toUpperCase();
      ctx.fillStyle = "#75edb8"; rounded(104, 230, Math.min(330, Math.max(190, 42 + type.length * 15)), 52, 26); ctx.fill();
      ctx.fillStyle = "#12241f"; ctx.font = "800 20px Arial, sans-serif"; ctx.fillText(type, 130, 264);
      ctx.fillStyle = "#fff"; ctx.font = "800 48px Arial, sans-serif";
      const titleLines = shareCanvasText(ctx, item.title || "A new opportunity for builders", 104, 370, 850, 58, 2);
      let y = 370 + Math.max(1, titleLines) * 58 + 20;
      ctx.fillStyle = "rgba(255,255,255,.78)"; ctx.font = "400 24px Arial, sans-serif";
      const descLines = shareCanvasText(ctx, item.description || "Explore the opportunity and its organiser details.", 104, y, 850, 34, 2);
      y += Math.max(1, descLines) * 34 + 28;
      const details = Array.isArray(item.details) ? item.details.filter(row => row?.label && row?.value).slice(0, 4) : [];
      if (details.length) {
        const top = Math.min(Math.max(y, 600), 640);
        ctx.fillStyle = "rgba(255,255,255,.075)"; rounded(104, top, 850, 108, 22); ctx.fill();
        details.forEach((detail, index) => {
          const col = index % 2, row = Math.floor(index / 2), x = 130 + col * 410, lineY = top + 40 + row * 45;
          ctx.fillStyle = "#75edb8"; ctx.font = "700 13px Arial, sans-serif"; ctx.fillText(String(detail.label).toUpperCase().slice(0, 22), x, lineY);
          ctx.fillStyle = "#fff"; ctx.font = "500 17px Arial, sans-serif"; shareCanvasText(ctx, String(detail.value), x + 135, lineY, 245, 22, 1);
        });
      }
      const officialUrl = validUrl(item.url) || `${location.origin}/opportunities`;
      const hackthetaUrl = validUrl(item.hackthetaUrl) || `${location.origin}/opportunities`;
      const cardTop = 790;
      ctx.fillStyle = "rgba(255,255,255,.09)"; rounded(104, cardTop, 850, 142, 22); ctx.fill();
      ctx.fillStyle = "#75edb8"; ctx.font = "800 15px Arial, sans-serif"; ctx.fillText("OFFICIAL ORGANISER WEBSITE", 132, cardTop + 38);
      ctx.fillStyle = "#fff"; ctx.font = "500 18px Arial, sans-serif"; shareCanvasText(ctx, officialUrl, 132, cardTop + 68, 790, 24, 1);
      ctx.fillStyle = "#75edb8"; ctx.font = "800 15px Arial, sans-serif"; ctx.fillText("EXPLORE ON HACKTHETA", 132, cardTop + 103);
      ctx.fillStyle = "#fff"; ctx.font = "500 18px Arial, sans-serif"; shareCanvasText(ctx, hackthetaUrl, 420, cardTop + 103, 500, 24, 1);
      ctx.fillStyle = "rgba(255,255,255,.56)"; ctx.font = "600 16px Arial, sans-serif"; ctx.fillText("KYZEPT.AI  ·  BUILT FOR PEOPLE WHO BUILD", 104, 974);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Could not create the share image.")), "image/png");
    } catch (error) { reject(error); }
  });
}
function downloadShareCard(blob, filename) {
  const objectUrl = URL.createObjectURL(blob); const link = document.createElement("a");
  link.href = objectUrl; link.download = filename; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}
function shareFilename(item) {
  const slug = String(item.title || item.type || "update").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 42) || "update";
  return `hacktheta-${slug}.png`;
}
async function shareExternally(item) {
  const url = validUrl(item.url) || `${location.origin}/`;
  const hackthetaUrl = validUrl(item.hackthetaUrl) || `${location.origin}/opportunities`;
  const normalized = { ...item, url, hackthetaUrl };
  const text = shareTextForItem(normalized);
  try {
    const blob = await makeShareCardBlob(normalized);
    const file = new File([blob], shareFilename(normalized), { type: "image/png" });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ title: normalized.title || "HackTheta", text, files: [file] });
      toast("Opportunity card shared with its links.");
      return;
    }
    downloadShareCard(blob, shareFilename(normalized));
    try {
      await navigator.clipboard.writeText(text);
      toast("Branded opportunity card downloaded and both links copied.");
    } catch {
      toast("Branded opportunity card downloaded. The official and HackTheta links are printed on it.");
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
    console.warn("Could not create share image", error);
    try { await navigator.clipboard.writeText(text); toast("Share text copied with both links."); }
    catch { toast("Could not share this item from this browser."); }
  }
}
async function shareViaWhatsApp(item, popup = null) {
  const url = validUrl(item.url) || `${location.origin}/`;
  const hackthetaUrl = validUrl(item.hackthetaUrl) || `${location.origin}/opportunities`;
  const normalized = { ...item, url, hackthetaUrl };
  const text = shareTextForItem(normalized);
  if (item.type === "opportunity") {
    try {
      const blob = await makeShareCardBlob(normalized);
      downloadShareCard(blob, shareFilename(normalized));
    } catch (error) {
      console.warn("Could not prepare the WhatsApp opportunity image", error);
    }
  }
  const destination = `https://wa.me/?text=${encodeURIComponent(text)}`;
  if (popup && !popup.closed) {
    try { popup.opener = null; popup.location.href = destination; }
    catch { popup.close(); }
    toast(item.type === "opportunity" ? "Branded card saved. Attach it in WhatsApp; both links are included in the message." : "Opening WhatsApp with both links.");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(item.type === "opportunity" ? "Branded card saved and both links copied. Open WhatsApp and attach the card." : "Both links copied. Open WhatsApp to share them.");
  } catch {
    toast(item.type === "opportunity" ? "Branded card saved. Your browser blocked the WhatsApp window and clipboard." : "Your browser blocked the WhatsApp window and clipboard.");
  }
}

async function sendSharedItemToConversation(item, conversationId, forwarded = false) {
  if (!currentUser || !db || !conversationId) throw new Error("Choose a chat before sharing.");
  const title = String(item.title || "HackTheta update").slice(0, 180);
  const description = String(item.description || "").slice(0, 600);
  const details = Array.isArray(item.details) ? item.details.slice(0, 6).map(row => ({ label: String(row?.label || "").slice(0, 40), value: String(row?.value || "").slice(0, 100) })).filter(row => row.label && row.value) : [];
  const url = validUrl(item.url) || `${location.origin}/`;
  const hackthetaUrl = validUrl(item.hackthetaUrl) || `${location.origin}/opportunities`;
  const sharedItem = { type: item.type || "update", title, description, details, url, hackthetaUrl, sourceName: String(item.sourceName || "").slice(0, 100), sourceId: String(item.sourceId || "").slice(0, 120) };
  const text = `${forwarded ? "Forwarded" : "Shared"} ${item.type || "update"}:\n${shareTextForItem({ ...sharedItem })}`.slice(0, 2000);
  const message = {
    authorUid: currentUser.uid,
    authorName: publicProfile?.displayName || currentUser.displayName || "Member",
    text, kind: "share", forwarded: Boolean(forwarded), sharedItem,
    createdAt: serverTimestamp()
  };
  // Generate a real preview image for opportunity cards in chat. If upload fails,
  // the structured branded card still renders with both organiser and site links.
  if (item.type === "opportunity") {
    try {
      const blob = await makeShareCardBlob({ ...item, ...sharedItem });
      const file = new File([blob], shareFilename(item), { type: "image/png" });
      message.attachment = await uploadChatFile(file, "file", conversationId);
    } catch (imageError) { console.warn("Opportunity preview image upload skipped", imageError); }
  }
  await addDoc(collection(db, "conversations", conversationId, "messages"), message);
  await updateDoc(doc(db, "conversations", conversationId), {
    lastMessage: `Shared: ${title}`.slice(0, 180), lastMessageSender: currentUser.uid,
    lastMessageAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
}
function shareTextForItem(item) {
  const title = String(item.title || "HackTheta update");
  const description = String(item.description || "See this update on HackTheta.");
  const details = Array.isArray(item.details) ? item.details.slice(0, 6).map(row => `${String(row?.label || "")}: ${String(row?.value || "")}`).filter(line => !line.startsWith(": ")) : [];
  const url = validUrl(item.url) || `${location.origin}/`;
  const hackthetaUrl = validUrl(item.hackthetaUrl) || `${location.origin}/opportunities`;
  return [title, description, ...details, `Official organiser website: ${url}`, `Explore on HackTheta: ${hackthetaUrl}`].filter(Boolean).join("\n").slice(0, 1800);
}

function closeShareContactPicker() {
  const picker = $("#shareContactPicker");
  if (picker) picker.hidden = true;
}
function openShareContactPicker(item) {
  if (!requireAccount()) return;
  const conversations = [...currentConversations].sort((a, b) => tsMillis(b.lastMessageAt || b.updatedAt) - tsMillis(a.lastMessageAt || a.updatedAt));
  let contacts = [];
  let contactsLoading = true;
  const modal = document.createElement("div");
  modal.id = "shareContactPicker";
  modal.className = "modal-backdrop share-picker-backdrop";
  modal.innerHTML = `<section class="modal share-picker-modal" role="dialog" aria-modal="true" aria-labelledby="sharePickerTitle">
    <button class="modal-close" type="button" data-share-picker-close aria-label="Close">×</button>
    <div class="eyebrow">SHARE WITH A BUILDER</div><h2 id="sharePickerTitle">Choose a contact</h2><p class="muted">Send to a recent chat or start a new conversation with a public builder.</p>
    <label class="share-picker-search-label"><span class="sr-only">Search contacts</span><input id="sharePickerSearch" type="search" placeholder="Search people, groups or chats…" autocomplete="off"></label>
    <div class="share-picker-list" id="sharePickerList"></div>
  </section>`;
  document.body.append(modal);
  const list = modal.querySelector("#sharePickerList");
  const search = modal.querySelector("#sharePickerSearch");
  const render = () => {
    const term = search.value.trim().toLowerCase();
    const visibleConversations = conversations.filter(conversation => {
      const label = conversationLabel(conversation).toLowerCase();
      const last = String(conversation.lastMessage || "").toLowerCase();
      return !term || label.includes(term) || last.includes(term);
    });
    const visibleContacts = contacts.filter(profile => [profile.displayName, profile.username, profile.college, profile.collegeShort, profile.course, ...(profile.skills || [])].join(" ").toLowerCase().includes(term));
    const chatMarkup = visibleConversations.length ? `<div class="share-picker-section-title">RECENT CHATS</div>${visibleConversations.map(conversation => {
      const label = conversationLabel(conversation);
      const photo = conversation.isGroup ? validUrl(conversation.groupPhotoUrl) : "";
      const avatar = photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : `<span>${esc(conversation.isGroup ? "✦" : initials(label))}</span>`;
      const preview = conversation.lastMessage || (conversation.isGroup ? "Group conversation" : "Direct conversation");
      return `<button type="button" class="share-picker-contact" data-share-conversation="${esc(conversation.id)}"><span class="share-picker-avatar ${conversation.isGroup ? "is-group" : ""}">${avatar}</span><span class="share-picker-contact-copy"><b>${esc(label)}</b><small>${esc(preview)}</small></span><span class="share-picker-send">Send</span></button>`;
    }).join("")}` : "";
    const contactMarkup = visibleContacts.length ? `<div class="share-picker-section-title">BUILDERS</div>${visibleContacts.map(profile => {
      const label = profile.displayName || "HackTheta builder";
      const photo = profileAvatarUrl(profile);
      const avatar = photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : `<span>${esc(initials(label))}</span>`;
      return `<button type="button" class="share-picker-contact" data-share-profile="${esc(profile.uid)}"><span class="share-picker-avatar">${avatar}</span><span class="share-picker-contact-copy"><b>${esc(label)}</b><small>@${esc(profile.username || "builder")}${profile.collegeShort || profile.college ? ` · ${esc(profile.collegeShort || profile.college)}` : ""}</small></span><span class="share-picker-send">Send</span></button>`;
    }).join("")}` : "";
    const emptyMarkup = contactsLoading ? '<div class="empty-note">Loading builders…</div>' : '<div class="empty-note">No matching contacts yet. Try another search or discover builders from the People page.</div>';
    list.innerHTML = chatMarkup + contactMarkup || emptyMarkup;
  };
  const finish = () => modal.remove();
  render();
  search.addEventListener("input", render);
  modal.querySelector("[data-share-picker-close]").addEventListener("click", finish);
  modal.addEventListener("click", event => { if (event.target === modal) finish(); });
  list.addEventListener("click", async event => {
    const button = event.target.closest("[data-share-conversation], [data-share-profile]");
    if (!button) return;
    button.disabled = true;
    button.querySelector(".share-picker-send").textContent = "Sending…";
    try {
      if (button.dataset.shareConversation) {
        const target = conversations.find(conversation => conversation.id === button.dataset.shareConversation);
        if (!target) throw new Error("That conversation is no longer available.");
        await sendSharedItemToConversation(item, target.id, false);
        toast(`Shared in ${conversationLabel(target)}.`);
      } else {
        const target = contacts.find(profile => profile.uid === button.dataset.shareProfile);
        if (!target) throw new Error("That builder is no longer available.");
        const conversationId = await startDirectConversation(target);
        if (!conversationId) throw new Error("Could not start a conversation with this builder.");
        await sendSharedItemToConversation(item, conversationId, false);
        toast(`Shared with ${target.displayName || "the builder"}.`);
      }
      finish();
    } catch (error) {
      button.disabled = false;
      button.querySelector(".share-picker-send").textContent = "Retry";
      toast(friendlyError(error));
    }
  });
  search.focus({ preventScroll: true });
  void searchPublicProfiles("", 50).then(results => {
    if (!modal.isConnected) return;
    const existingPeople = new Set(conversations.filter(row => !row.isGroup).map(row => (row.participants || []).find(uid => uid !== currentUser?.uid)).filter(Boolean));
    contacts = results.filter(profile => profile.uid !== currentUser?.uid && !existingPeople.has(profile.uid));
    contactsLoading = false;
    render();
  }).catch(error => {
    console.warn("Could not load share contacts", error);
    contactsLoading = false;
    if (modal.isConnected) render();
  });
}
async function forwardSharedItem(item) {
  await openShareContactPicker(item);
}
function openShareMenu(item) {
  if (item.visibility === "private" || item.visibility === "followers") {
    void chooseInApp("Sharing is restricted", "This item is not public. Change its visibility to Public before forwarding or sharing it outside its allowed audience.", [{ value: "cancel", label: "Close", variant: "outline" }]);
    return;
  }
  const old = document.getElementById("shareActionPicker");
  old?.remove();
  const url = validUrl(item.url) || `${location.origin}/`;
  const modal = document.createElement("div");
  modal.id = "shareActionPicker";
  modal.className = "modal-backdrop share-picker-backdrop";
  modal.innerHTML = `<section class="modal share-picker-modal share-action-modal" role="dialog" aria-modal="true" aria-labelledby="shareActionTitle">
    <button class="modal-close" type="button" data-share-action-close aria-label="Close">×</button>
    <div class="eyebrow">SHARE WITH YOUR NETWORK</div><h2 id="shareActionTitle">Share this update</h2>
    <p class="muted">Choose a contact in WhatsApp, your device share sheet, or a HackTheta conversation.</p>
    ${item.type === "opportunity" ? `<article class="share-opportunity-card"><div class="share-card-brand"><img src="/kyzept-ai-logo-white.png" alt="Kyzept.ai"><b>HACKTHETA</b><small>OPPORTUNITY CARD</small></div><div class="share-card-source">${esc(item.sourceName || item.websiteName || "Source details on listing")}</div><h3>${esc(item.title)}</h3><p>${esc(item.description||"Discover this opportunity on HackTheta.")}</p>${Array.isArray(item.details)&&item.details.length?`<div class="share-card-facts">${item.details.slice(0,4).map(row=>`<span><b>${esc(row.label)}</b>${esc(row.value)}</span>`).join("")}</div>`:""}<footer>KYZEPT.AI · HACKTHETA <span>DISCOVER · CONNECT · BUILD</span></footer><div class="share-card-link-row"><small>Official website</small><b>${esc(item.url || "")}</b><small>HackTheta directory</small><b>${esc(item.hackthetaUrl || `${location.origin}/opportunities`)}</b></div></article>` : ""}
    ${Array.isArray(item.details) && item.details.length ? `<div class="share-opportunity-preview">${item.details.slice(0,4).map(row => `<span><b>${esc(row.label)}</b>${esc(row.value)}</span>`).join("")}</div>` : ""}
    <div class="share-action-list">
      <button class="share-action-option" type="button" data-share-whatsapp><span class="share-action-icon">↗</span><span><b>WhatsApp</b><small>${item.type === "opportunity" ? "Save the branded card and share it with both links" : "Open WhatsApp with the share text and links"}</small></span><span class="share-action-arrow">→</span></button>
      <button class="share-action-option" type="button" data-share-native><span class="share-action-icon">⇧</span><span><b>More apps and contacts</b><small>Open your device share sheet</small></span><span class="share-action-arrow">→</span></button>
      <button class="share-action-option" type="button" data-share-chat><span class="share-action-icon">✉</span><span><b>HackTheta chat</b><small>Send directly to a person or group</small></span><span class="share-action-arrow">→</span></button>
      <button class="share-action-option" type="button" data-share-copy><span class="share-action-icon">⧉</span><span><b>Copy both links</b><small>Copy organiser and HackTheta destinations</small></span><span class="share-action-arrow">→</span></button>
    </div>
  </section>`;
  document.body.append(modal);
  const close = () => modal.remove();
  modal.querySelector("[data-share-action-close]").addEventListener("click", close);
  modal.addEventListener("click", event => { if (event.target === modal) close(); });
  // Keep these actions synchronous with the actual click for browser share permissions.
  modal.querySelector("[data-share-whatsapp]").addEventListener("click", () => {
    const popup = window.open("about:blank", "_blank");
    close();
    void shareViaWhatsApp(item, popup);
  });
  modal.querySelector("[data-share-native]").addEventListener("click", () => { close(); void shareExternally(item); });
  modal.querySelector("[data-share-chat]").addEventListener("click", () => { close(); void forwardSharedItem(item); });
  modal.querySelector("[data-share-copy]").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(shareTextForItem({ ...item, url, hackthetaUrl: validUrl(item.hackthetaUrl) || `${location.origin}/opportunities` })); toast("Official website and HackTheta links copied."); close(); }
    catch { toast("Clipboard access was blocked by your browser."); }
  });
}
// In-memory copy of every post currently on screen. Votes, comments and edits patch this copy and
// the visible cards directly, so interactions feel instant and never need a full feed reload.
const socialPostCache = new Map();
const pendingVotes = new Set();
const renderPostCounts = post => `<button type="button" class="social-count-link" data-social-voters="upvote" data-post-id="${esc(post.id)}" aria-label="View ${Number(post.upvote_count || 0)} upvoters">▲ <b>${Number(post.upvote_count || 0)}</b> upvotes</button><button type="button" class="social-count-link" data-social-voters="downvote" data-post-id="${esc(post.id)}" aria-label="View ${Number(post.downvote_count || 0)} downvoters">▼ <b>${Number(post.downvote_count || 0)}</b> downvotes</button><button type="button" class="social-count-link" data-social-comments="${esc(post.id)}" aria-label="View ${Number(post.comment_count || 0)} comments">▤ <b>${Number(post.comment_count || 0)}</b> comments</button><span>↻ ${Number(post.share_count || 0)} shares</span>`;
const socialFeedCacheKey = () => currentUser ? `hv-social-feed-v2:${currentUser.uid}:${socialFeedType}` : "";
function patchFeedCache(postId, patch, { remove = false } = {}) {
  const key = socialFeedCacheKey(); if (!key) return;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key) || "null"); if (!cached?.posts) return;
    cached.posts = remove ? cached.posts.filter(p => p.id !== postId) : cached.posts.map(p => p.id === postId ? { ...p, ...patch } : p);
    sessionStorage.setItem(key, JSON.stringify(cached));
  } catch {}
}
function updatePostCards(postId, patch) {
  const post = socialPostCache.get(postId) || { id: postId };
  Object.assign(post, patch); socialPostCache.set(postId, post);
  document.querySelectorAll(`[data-social-post="${CSS.escape(postId)}"]`).forEach(card => {
    const counts = card.querySelector(".social-post-counts"); if (counts) { counts.innerHTML = renderPostCounts(post); bindSocialPostActions(card); }
    card.querySelectorAll("[data-social-vote]").forEach(b => b.setAttribute("aria-pressed", String((post.viewer_vote || null) === b.dataset.socialVote)));
    if ("content" in patch) { const text = card.querySelector(".social-post-text"); if (text) text.textContent = post.content; }
  });
  patchFeedCache(postId, patch);
}
function nextVoteState(post, value) {
  const prev = post.viewer_vote || null;
  let up = Number(post.upvote_count || 0), down = Number(post.downvote_count || 0);
  if (prev === "upvote") up--; if (prev === "downvote") down--;
  const vote = prev === value ? null : value;
  if (vote === "upvote") up++; if (vote === "downvote") down++;
  return { viewer_vote: vote, upvote_count: Math.max(0, up), downvote_count: Math.max(0, down) };
}
function renderSocialPost(post) {
  socialPostCache.set(post.id, post);
  const author = post.author || {};
  const own = post.author_id === currentUser?.uid;
  const vote = post.viewer_vote || null;
  const media = validUrl(post.media_url || "");
  const mediaMarkup = media && post.media_type === "image" ? `<a class="social-post-media" href="${esc(media)}" target="_blank" rel="noopener noreferrer"><img src="${esc(media)}" alt="Post attachment" loading="lazy" decoding="async"></a>`
    : media && post.media_type === "video" ? `<div class="social-post-media"><video src="${esc(media)}" controls preload="metadata" playsinline></video></div>` : "";
  const hashtags = (post.hashtags || []).slice(0, 12).map(tag => `<span>#${esc(tag)}</span>`).join("");
  const id = esc(post.id);
  return `<article class="social-post-card" data-social-post="${id}">
    <header class="social-post-author">${socialAvatarLink(author)}<div class="social-author-copy"><button type="button" data-social-profile="${esc(author.username || "")}">${esc(author.display_name || "HackTheta builder")}${author.is_verified ? " ✓" : ""}</button><small>@${esc(author.username || "builder")} · <span class="social-post-time">${esc(socialTime(post.created_at))}</span>${post.edited_at ? " · edited" : ""}</small></div><span class="social-post-visibility">${esc(post.visibility || "public")}</span></header>
    <p class="social-post-text">${esc(post.content || "")}</p>${mediaMarkup}${hashtags ? `<div class="social-post-tags">${hashtags}</div>` : ""}
    <div class="social-post-counts">${renderPostCounts(post)}</div>
    <div class="social-post-actions"><button type="button" data-social-vote="upvote" data-post-id="${id}" aria-pressed="${vote === "upvote"}">▲ Upvote</button><button type="button" data-social-vote="downvote" data-post-id="${id}" aria-pressed="${vote === "downvote"}">▼ Downvote</button><button type="button" data-social-detail="${id}">Open post</button><button type="button" data-social-comments="${id}">Comment</button><button type="button" data-social-repost="${id}">↻ Repost</button><button type="button" data-social-share="${id}">↗ Share</button>${own ? `<button type="button" data-social-edit="${id}">Edit</button><button type="button" data-social-delete="${id}">Delete</button>` : `<button type="button" data-social-report="${id}">Report</button>`}</div>
    <div class="social-comment-panel" data-social-comment-panel="${id}" hidden></div>
  </article>`;
}
function bindSocialPostActions(root) {
  const bind = (selector, handler) => root.querySelectorAll(selector).forEach(button => {
    if (button.dataset.bound === "1") return;
    button.dataset.bound = "1";
    button.addEventListener("click", () => handler(button));
  });
  bind("[data-social-profile]", button => navigateToProfile(button.dataset.socialProfile));
  bind("[data-social-detail]", button => navigateToPost(button.dataset.socialDetail));
  bind("[data-social-vote]", async button => {
    const postId = button.dataset.postId, value = button.dataset.socialVote;
    const post = socialPostCache.get(postId);
    if (!post) return;
    if (post.author_id && post.author_id === currentUser?.uid) { toast("You cannot vote on your own post."); return; }
    if (pendingVotes.has(postId)) return;
    pendingVotes.add(postId);
    const previous = { viewer_vote: post.viewer_vote || null, upvote_count: post.upvote_count, downvote_count: post.downvote_count };
    updatePostCards(postId, nextVoteState(post, value)); // instant feedback
    try {
      const result = await socialRequest("vote", { postId, value });
      const confirmed = { viewer_vote: result.vote || null };
      if (result.upvote_count != null) { confirmed.upvote_count = result.upvote_count; confirmed.downvote_count = result.downvote_count; }
      updatePostCards(postId, confirmed);
    } catch (error) { updatePostCards(postId, previous); toast(error.message); }
    finally { pendingVotes.delete(postId); }
  });
  bind("[data-social-comments]", button => toggleSocialComments(button.dataset.socialComments));
  bind("[data-social-voters]", button => openVotersModal(button.dataset.postId, button.dataset.socialVoters));
  bind("[data-social-repost]", async button => {
    if (button.dataset.busy === "1") return;
    button.dataset.busy = "1"; const label = button.textContent; button.textContent = "↻ Reposted";
    try { await socialRequest("repost", { postId: button.dataset.socialRepost }); toast("Reposted to your network."); }
    catch (error) { button.textContent = label; toast(error.message); }
    finally { button.dataset.busy = "0"; }
  });
  bind("[data-social-share]", button => {
    const postId = button.dataset.socialShare;
    const card = button.closest("[data-social-post]");
    const title = card?.querySelector(".social-post-text")?.textContent?.trim().slice(0, 120) || "A builder update on HackTheta";
    const visibility = card?.querySelector(".social-post-visibility")?.textContent?.trim() || "public";
    const author = card?.querySelector(".social-author-copy button")?.textContent?.trim() || "A HackTheta builder";
    openShareMenu({ type: "post", title, description: `${author} shared an update with the HackTheta community.`, url: `${location.origin}/post/${encodeURIComponent(postId)}`, sourceId: postId, visibility });
  });
  bind("[data-social-report]", button => {
    navigateToRoute("reports"); setTimeout(() => { const type=$("#reportTargetType"); const target=$("#reportTargetId"); if(type&&target){type.value="post";target.value=button.dataset.socialReport;updateReportFields();} }, 0);
  });
  bind("[data-social-delete]", async button => {
    if (!(await confirmInApp("Delete this post? It will be soft-deleted and removed from public feeds.", "Delete post"))) return;
    const postId = button.dataset.socialDelete;
    try {
      await socialRequest("delete-post", { postId });
      document.querySelectorAll(`[data-social-post="${CSS.escape(postId)}"]`).forEach(card => card.remove());
      socialPostCache.delete(postId); patchFeedCache(postId, {}, { remove: true });
      toast("Post deleted.");
      if (currentRouteName() === "post-detail") navigateToRoute("posts");
    } catch (error) { toast(error.message); }
  });
  bind("[data-social-edit]", async button => {
    const card = button.closest("[data-social-post]"); const current = card?.querySelector(".social-post-text")?.textContent || "";
    const updated = await promptInApp("Edit your post", "Update the text of your post (up to 3,000 characters).", current, "Post text");
    if (updated === null) return;
    try { const result = await socialRequest("edit-post", { postId: button.dataset.socialEdit, content: updated }); updatePostCards(button.dataset.socialEdit, { content: result.post?.content ?? updated, hashtags: result.post?.hashtags }); toast("Post updated."); }
    catch (error) { toast(error.message); }
  });
}

function renderVoterRows() {
  const host = $("#socialVoterList");
  if (!host) return;
  const queryText = String($("#socialVoterSearch")?.value || "").trim().toLowerCase();
  const visible = voterModalRows.filter(voter => !queryText || `${voter.display_name || ""} ${voter.username || ""}`.toLowerCase().includes(queryText));
  if (!visible.length) {
    if (voterModalError) {
      host.innerHTML = `<div class="social-voter-empty"><span aria-hidden="true">!</span><b>Could not load voters.</b><small>${esc(voterModalError)}</small><button type="button" class="btn btn-outline btn-small" id="socialVoterRetry">Try again</button></div>`;
    } else {
      const message = voterModalRows.length
        ? "No loaded voters match that search. Load more voters or try another name."
        : voterModalHiddenCount
          ? "Voter profiles are hidden by their privacy settings."
          : voterModalHasMore
            ? "No visible voters on this page. Load more to continue."
            : "No one has voted this way yet.";
      host.innerHTML = `<div class="social-voter-empty"><span aria-hidden="true">${voterModalHiddenCount ? "◌" : "✦"}</span><b>${message}</b><small>Profile visibility and block settings are respected.</small></div>`;
    }
  } else {
    host.innerHTML = visible.map(voter => `<button type="button" class="social-voter-row" data-voter-profile="${esc(voter.username)}"><span class="social-voter-avatar">${socialAvatar(voter)}</span><span class="social-voter-copy"><b>${esc(voter.display_name || "HackTheta builder")}${voter.is_verified ? ' <i class="social-verified-mark">✓</i>' : ""}</b><small>@${esc(voter.username)}</small></span><span class="social-voter-type">${voter.vote_type === "downvote" ? "Downvoted" : "Upvoted"}</span><time>${esc(socialTime(voter.voted_at))}</time></button>`).join("");
  }
  const privacy = $("#socialVoterPrivacyNote");
  if (privacy) privacy.textContent = voterModalHiddenCount ? `${voterModalHiddenCount} ${voterModalHiddenCount === 1 ? "profile is" : "profiles are"} hidden by privacy or block settings.` : "Only profiles you are allowed to view are shown.";
  const more = $("#socialVoterLoadMore");
  if (more) { more.hidden = !voterModalHasMore; more.disabled = voterModalLoading; more.textContent = voterModalLoading ? "Loading…" : "Load more"; }
}

async function loadVoterPage({ reset = false } = {}) {
  if (!voterModalPostId || voterModalLoading) return;
  const host = $("#socialVoterList");
  const offset = reset ? 0 : voterModalOffset;
  const requestedPostId = voterModalPostId;
  const requestedType = voterModalType;
  const requestId = ++voterModalRequestId;
  if (reset) {
    voterModalRows = []; voterModalOffset = 0; voterModalHasMore = false; voterModalHiddenCount = 0; voterModalError = "";
    if (host) host.innerHTML = '<div class="social-voter-skeleton"><i></i><i></i><i></i></div>';
  }
  voterModalLoading = true;
  renderVoterRows();
  try {
    const data = await socialRequest("voters", { postId: requestedPostId, voteType: requestedType, offset });
    if (requestId !== voterModalRequestId || voterModalPostId !== requestedPostId || voterModalType !== requestedType || $("#socialVotersModal")?.hidden) return;
    voterModalError = "";
    voterModalRows.push(...(data.voters || []));
    voterModalOffset = Number(data.nextOffset ?? (offset + (data.voters || []).length));
    voterModalHasMore = Boolean(data.hasMore);
    voterModalHiddenCount += Number(data.hiddenCount || 0);
  } catch (error) {
    if (requestId === voterModalRequestId) voterModalError = error.message || "Please try again.";
  } finally {
    if (requestId === voterModalRequestId) {
      voterModalLoading = false;
      renderVoterRows();
    }
  }
}

function selectVoterType(type) {
  if (!['upvote', 'downvote'].includes(type) || voterModalType === type) return;
  // Invalidate an in-flight page for the previous tab before starting this one.
  // Otherwise a fast tab change could be ignored while the old request is pending.
  voterModalRequestId += 1;
  voterModalLoading = false;
  voterModalType = type;
  $("#socialVotersModal")?.querySelectorAll("[data-voter-type]").forEach(button => {
    const active = button.dataset.voterType === type;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  void loadVoterPage({ reset: true });
}

function openVotersModal(postId, type = "upvote") {
  if (!requireAccount()) return;
  const post = socialPostCache.get(postId);
  if (!post) { toast("This post is no longer available. Refresh the feed and try again."); return; }
  voterModalPostId = postId;
  voterModalType = ["upvote", "downvote"].includes(type) ? type : "upvote";
  voterModalRequestId += 1; voterModalLoading = false;
  voterModalRows = []; voterModalOffset = 0; voterModalHasMore = false; voterModalHiddenCount = 0; voterModalError = "";
  voterModalReturnFocus = document.activeElement;
  $("#socialVotersTitle").textContent = "Post votes";
  $("#socialVotersDescription").textContent = "Explore the builders who reacted to this post. Select a member to open their profile.";
  $("#socialUpvoterCount").textContent = Number(post.upvote_count || 0);
  $("#socialDownvoterCount").textContent = Number(post.downvote_count || 0);
  $("#socialVoterSearch").value = "";
  $("#socialVotersModal").querySelectorAll("[data-voter-type]").forEach(button => {
    const active = button.dataset.voterType === voterModalType;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  $("#socialVotersModal").hidden = false;
  void loadVoterPage({ reset: true });
}

function closeVotersModal() {
  const modal = $("#socialVotersModal");
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  voterModalRequestId += 1;
  voterModalPostId = null; voterModalRows = []; voterModalLoading = false;
  voterModalReturnFocus?.focus?.({ preventScroll: true });
  voterModalReturnFocus = null;
}

function navigateToPost(postId) {
  if (!postId) return;
  navigateToRoute(`/post/${encodeURIComponent(postId)}`);
}
async function loadSocialPostDetail(postId) {
  const host = $("#socialPostDetail"); if (!host || !postId) return;
  // Opening a post from the feed already has its data, so show it immediately and refresh in the background.
  const known = socialPostCache.get(postId);
  if (known?.author) { host.innerHTML = renderSocialPost(known); bindSocialPostActions(host); }
  else host.innerHTML = '<div class="loading-card">Loading post…</div>';
  try {
    const data = await socialRequest("post-detail", { postId });
    if (currentRouteName() !== "post-detail" || !location.pathname.includes(postId)) return;
    if (!data.post) { host.innerHTML = '<div class="empty-note">This post is unavailable.</div>'; return; }
    if (known?.author && host.querySelector(`[data-social-post="${CSS.escape(postId)}"]`)) updatePostCards(postId, data.post);
    else { host.innerHTML = renderSocialPost(data.post); bindSocialPostActions(host); }
  } catch (error) { if (!known?.author) host.innerHTML = `<div class="empty-note">${esc(error.message)}</div>`; }
}

async function loadSocialFeed({ reset = false } = {}) {
  const host = $("#socialPostList"); if (!host || socialFeedLoading) return;
  if (!currentUser) { host.innerHTML = '<div class="empty-note">Sign in to explore community posts.</div>'; return; }
  const cacheKey = socialFeedCacheKey();
  let cacheIsFresh = false;
  if (reset) {
    socialFeedCursor = null;
    try {
      const cached = JSON.parse(sessionStorage.getItem(cacheKey) || "null");
      if (cached?.savedAt && Date.now() - cached.savedAt < 5 * 60 * 1000 && Array.isArray(cached.posts)) {
        host.innerHTML = cached.posts.map(renderSocialPost).join("") || '<div class="empty-note">No posts yet. Share an idea, a question or a lesson learned.</div>';
        socialFeedCursor = cached.nextCursor || null;
        $("#socialLoadMore").hidden = !socialFeedCursor;
        bindSocialPostActions(host);
        cacheIsFresh = Date.now() - cached.savedAt < 120 * 1000;
      } else host.innerHTML = '<div class="loading-card">Loading posts…</div>';
    } catch { host.innerHTML = '<div class="loading-card">Loading posts…</div>'; }
    // A recent feed is already painted from session cache. Avoid a second request
    // every time the user briefly visits another route and returns to Posts.
    if (cacheIsFresh) return;
  }
  socialFeedLoading = true;
  try {
    const data = await socialRequest("feed", { type: socialFeedType, cursor: socialFeedCursor });
    const posts = data.posts || [];
    const markup = posts.map(renderSocialPost).join("");
    if (reset) host.innerHTML = markup || '<div class="empty-note">No posts yet. Share an idea, a question or a lesson learned.</div>';
    else if (markup) host.insertAdjacentHTML("beforeend", markup);
    socialFeedCursor = data.nextCursor || null;
    $("#socialLoadMore").hidden = !socialFeedCursor;
    if (reset) { try { sessionStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), posts, nextCursor: socialFeedCursor })); } catch {} }
    bindSocialPostActions(host);
  } catch (error) { if (reset && !host.querySelector("[data-social-post]")) host.innerHTML = `<div class="empty-note">Could not load posts. ${esc(error.message)}</div>`; else if (!reset) toast(error.message); }
  finally { socialFeedLoading = false; }
}
const renderCommentRow = (comment, { pending = false } = {}) => {
  const author = comment.author || {};
  const authorName = esc(author.display_name || "Builder");
  const profileLink = /^[A-Za-z0-9_]{3,24}$/.test(String(author.username || ""))
    ? `<button type="button" class="social-comment-person" data-social-profile="${esc(author.username)}">${socialAvatar(author)}<b>${authorName}</b>${author.is_verified ? '<span class="social-verified-mark">✓</span>' : ''}</button>`
    : `<span class="social-comment-person">${socialAvatar(author)}<b>${authorName}</b></span>`;
  return `<div class="social-comment-row${pending ? " is-pending" : ""}" ${comment.id ? `data-comment-id="${esc(comment.id)}"` : ""}><div class="social-comment-body">${profileLink}<p>${esc(comment.content)}</p><small>${pending ? "Sending…" : esc(socialTime(comment.created_at))}</small></div></div>`;
};
async function toggleSocialComments(postId) {
  const panel = document.querySelector(`[data-social-comment-panel="${CSS.escape(postId)}"]`);
  if (!panel) return;
  if (!panel.hidden) { panel.hidden = true; return; }
  panel.hidden = false;
  // Put the cursor in the composer on the same interaction; the list hydrates below it.
  requestAnimationFrame(() => panel.querySelector(".social-comment-form input")?.focus({ preventScroll: true }));
  // The form is available immediately; the existing comments stream in underneath it.
  if (!panel.querySelector("form")) {
    panel.innerHTML = '<div class="social-comment-list"><div class="empty-note">Loading comments…</div></div><form class="social-comment-form"><input maxlength="1200" required placeholder="Write a thoughtful comment…"><button class="btn btn-primary btn-small" type="submit">Send</button></form>';
    const list = panel.querySelector(".social-comment-list");
    const form = panel.querySelector("form");
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const input = form.querySelector("input"); const content = input.value.trim(); if (!content) return;
      if (!requireAccount()) return;
      input.value = "";
      list.querySelector(".empty-note")?.remove();
      const me = { display_name: publicProfile?.displayName || currentUser.displayName || "You", avatar_url: profileAvatarUrl(publicProfile, currentUser.photoURL) };
      list.insertAdjacentHTML("beforeend", renderCommentRow({ author: me, content }, { pending: true }));
      const row = list.lastElementChild;
      try {
        const { comment } = await socialRequest("comment", { postId, content });
        row.outerHTML = renderCommentRow({ ...comment, author: comment.author || me });
        bindSocialPostActions(panel);
        const post = socialPostCache.get(postId);
        updatePostCards(postId, { comment_count: Number(post?.comment_count || 0) + 1 });
      } catch (error) { row.remove(); input.value = content; toast(error.message); }
    });
    try {
      const data = await socialRequest("comments", { postId });
      const comments = data.comments || [];
      // Keep any comment the user already sent while this list was loading (its row is still referenced by the submit handler).
      [...list.children].filter(el => !el.classList.contains("is-pending")).forEach(el => el.remove());
      const hasPending = Boolean(list.querySelector(".is-pending"));
      const shown = new Set([...list.querySelectorAll("[data-comment-id]")].map(el => el.dataset.commentId));
      list.insertAdjacentHTML("afterbegin", comments.filter(c => !shown.has(c.id)).map(c => renderCommentRow(c)).join("") || (hasPending ? "" : '<div class="empty-note">No comments yet. Start a constructive conversation.</div>'));
      bindSocialPostActions(panel);
    } catch (error) { list.querySelector(".empty-note")?.remove(); list.insertAdjacentHTML("afterbegin", `<div class="empty-note">${esc(error.message)}</div>`); }
  }
}
async function reconcileLegacyBuilderDirectory() {
  if (!currentUser) return;
  const storageKey = "hv-public-directory-reconcile-v19";
  try {
    const lastRun = Number(localStorage.getItem(storageKey) || 0);
    if (Date.now() - lastRun < 24 * 60 * 60 * 1000) return;
    const token = await currentUser.getIdToken();
    const response = await fetch("/api/profile-directory-reconcile", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}"
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Directory refresh failed (${response.status}).`);
    localStorage.setItem(storageKey, String(Date.now()));
    const ownProfile = await getDoc(doc(db, "publicProfiles", currentUser.uid));
    if (ownProfile.exists()) {
      publicProfile = ownProfile.data();
      renderMyProfile();
    }
    if (Number(result.restored || 0) > 0) {
      if (currentRouteName() === "people") void searchPeople();
      console.info(`Restored ${Number(result.restored)} legacy public Builder profiles.`);
    }
  } catch (error) {
    console.warn("Legacy Builder directory refresh deferred", error);
  }
}

async function syncSocialProfile(profile) {
  if (!profile?.username || !currentUser) return null;
  const avatarUrl = profileAvatarUrl(profile, Object.prototype.hasOwnProperty.call(profile, "avatarUrl") ? "" : currentUser.photoURL);
  return socialRequest("sync-profile", { username: profile.username, displayName: profile.displayName, bio: profile.bio, avatarUrl, website: profile.website || profile.portfolio, coverUrl: profile.coverUrl, location: [profile.city, profile.country].filter(Boolean).join(", "), pronouns: profile.pronouns, githubUrl: profile.github, linkedinUrl: profile.linkedin, portfolioUrl: profile.portfolio, visibility: profile.profileVisibility });
}
async function createSocialPost(event) {
  event.preventDefault(); if (!requireAccount()) return;
  const content = $("#socialPostContent").value.trim(); const message = $("#socialPostMessage");
  if (!content) { message.textContent = "Write something before publishing."; return; }
  let mediaUrl = $("#socialPostMediaUrl").value.trim(); let mediaType = $("#socialPostMediaType").value;
  const file = $("#socialPostMediaFile")?.files?.[0];
  if (file && mediaUrl) { message.textContent = "Use either an uploaded image or a media URL, not both."; return; }
  if (file && file.size > 8 * 1024 * 1024) { message.textContent = "Images must be 8 MB or smaller."; return; }
  if (file && !["image/jpeg","image/png","image/webp"].includes(file.type)) { message.textContent = "Use a JPG, PNG or WebP image."; return; }
  if (mediaUrl && !mediaType) { message.textContent = "Choose image or video for your attachment."; return; }
  const button = $("#publishSocialPost"); button.disabled = true; message.textContent = file ? "Uploading image…" : "Publishing…";
  try {
    if (file) {
      const token = await currentUser.getIdToken();
      const preparedResponse = await fetch("/api/community-media", { method:"POST", headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`}, body:JSON.stringify({action:"create-upload",fileName:file.name,contentType:file.type,size:file.size}) });
      const prepared = await preparedResponse.json().catch(()=>({}));
      if (!preparedResponse.ok) throw new Error(prepared.error || "Could not prepare the image upload.");
      const {error:uploadError}=await supabaseClient.storage.from(prepared.bucket).uploadToSignedUrl(prepared.path,prepared.token,file,{contentType:file.type,upsert:false});
      if(uploadError)throw new Error(uploadError.message || "Image upload failed.");
      mediaUrl=prepared.publicUrl; mediaType="image";
    }
    await socialRequest("create-post", { content, mediaUrl, mediaType, visibility: $("#socialPostVisibility").value });
    $("#socialPostForm").reset(); message.textContent = "Post published."; $("#socialPostForm").hidden = true; $("#focusPostComposer").setAttribute("aria-expanded", "false"); toast("Post published."); void loadProfileStats(); await loadSocialFeed({ reset: true });
  } catch (error) { message.textContent = error.message; }
  finally { button.disabled = false; }
}
async function loadPublicProfilePage(username) {
  const host = $("#publicProfileContent"); if (!host || !username) return;
  host.innerHTML = '<div class="loading-card">Loading builder profile…</div>';
  try {
    const previewAsPublic = new URLSearchParams(location.search).get("preview") === "public"
      && Boolean(currentUser && publicProfile?.username && publicProfile.username.toLowerCase() === username.toLowerCase());
    const data = await socialRequest("profile", { username, publicPreview: previewAsPublic }); publicProfilePageData = data;
    const p = data.profile;
    // The signed-in owner's canonical Firebase profile wins over a lagging social
    // projection, keeping the profile preview in sync with the main profile/feed.
    if (currentUser && p?.id === currentUser.uid) p.avatar_url = profileAvatarUrl(publicProfile, currentUser.photoURL) || null;
    const showNetworkCounts = p.show_network_counts !== false || (p.id === currentUser?.uid && !previewAsPublic);
    const previewBanner = previewAsPublic ? `<div class="public-profile-preview-banner" role="status"><div><span class="eyebrow">PUBLIC VIEW PREVIEW</span><b>This is what visitors can see.</b><small>${publicProfile?.profileVisibility === "public" ? "Only public profile details, posts and hackathon entries are shown." : "Your profile is not public. Visitors see only this restricted profile card until you change visibility."}</small></div><button class="btn btn-preview-exit" type="button" id="exitPublicProfilePreview">✕ Exit preview</button></div>` : "";
    if (data.profileRestricted) {
      const cover = validUrl(p.cover_url) ? `style="background-image:url('${esc(validUrl(p.cover_url))}')"` : "";
      const followLabel = data.followStatus === "active" ? "Following" : data.followStatus === "pending" ? "Requested" : "Request to follow";
      const restrictedCopy = previewAsPublic ? `This is your ${p.profile_visibility === "private" ? "private" : "followers-only"} profile. Visitors cannot see your private posts or profile details.` : `This is a ${p.profile_visibility === "private" ? "private" : "followers-only"} profile. Follow this builder to request access to their posts and shared profile details.`;
      host.innerHTML = `${previewBanner}<div class="public-profile-shell"><div class="public-profile-cover" ${cover}></div><div class="public-profile-main"><div class="public-profile-identity">${socialAvatar(p,"public-profile-avatar")}<div class="public-profile-heading"><h1>${esc(p.display_name)}</h1><p>@${esc(p.username)}</p></div></div><p class="public-profile-bio">${esc(restrictedCopy)}</p><div class="public-profile-stats">${showNetworkCounts ? `<div class="public-profile-stat"><b>${Number(p.follower_count||0)}</b><span>Followers</span></div>` : ""}<div class="public-profile-stat"><b>${Number(p.post_count||0)}</b><span>Posts</span></div><div class="public-profile-stat"><b>${Number(p.upvote_count||0)}</b><span>Upvotes</span></div><div class="public-profile-stat"><b>${Number(data.hackathonCount||0)}</b><span>Hackathons</span></div></div>${previewAsPublic ? "" : `<div class="public-profile-actions"><button class="btn btn-primary" id="publicProfileFollow">${followLabel}</button><button class="btn btn-outline" id="publicProfileReport">Report</button></div>`}</div></div>`;
      $("#exitPublicProfilePreview")?.addEventListener("click", () => navigateToRoute("profile"));
      $("#publicProfileFollow")?.addEventListener("click", async () => { try { if(data.followStatus) await socialRequest("unfollow",{username:p.username}); else { const result=await socialRequest("follow",{username:p.username}); data.followStatus=result.status; } await loadPublicProfilePage(p.username); } catch(error){toast(error.message);} });
      $("#publicProfileReport")?.addEventListener("click",()=>{navigateToRoute("reports");setTimeout(()=>{const type=$("#reportTargetType");const usernameField=$("#reportUsername");if(type&&usernameField){type.value="user";usernameField.value=p.username;updateReportFields();}},0);});
      return;
    }
    const cover = validUrl(p.cover_url) ? `style="background-image:url('${esc(validUrl(p.cover_url))}')"` : "";
    const followLabel = data.followStatus === "active" ? "Following" : data.followStatus === "pending" ? "Requested" : "Follow";
    host.innerHTML = `${previewBanner}<div class="public-profile-shell"><div class="public-profile-cover" ${cover}></div><div class="public-profile-main"><div class="public-profile-identity">${socialAvatar(p,"public-profile-avatar")}<div class="public-profile-heading"><h1>${esc(p.display_name)} ${p.is_verified ? "✓" : ""}</h1><p>@${esc(p.username)}</p></div></div><div class="public-profile-actions">${p.id !== currentUser.uid ? `<button class="btn btn-primary" id="publicProfileFollow">${followLabel}</button><button class="btn btn-outline" id="publicProfileMessage">Message</button><button class="btn btn-outline" id="publicProfileReport">Report</button><button class="btn btn-outline" id="publicProfileBlock">Block</button>` : previewAsPublic ? "" : `<button class="btn btn-primary" id="publicProfileEdit">Edit profile</button>`}</div><p class="public-profile-bio">${esc(p.bio || "This builder has not added a bio yet.")}</p><div class="member-links">${safeExternalLink(p.website,"Website")}${safeExternalLink(p.github_url,"GitHub")}${safeExternalLink(p.linkedin_url,"LinkedIn")}${safeExternalLink(p.portfolio_url,"Portfolio")}</div><div class="public-profile-stats">${showNetworkCounts ? `<button type="button" class="public-profile-stat public-profile-stat-button" data-profile-tab="followers"><b>${Number(p.follower_count||0)}</b><span>Followers</span></button><button type="button" class="public-profile-stat public-profile-stat-button" data-profile-tab="following"><b>${Number(p.following_count||0)}</b><span>Following</span></button>` : ""}<div class="public-profile-stat"><b>${Number(p.post_count||0)}</b><span>Posts</span></div><div class="public-profile-stat"><b>${Number(p.upvote_count||0)}</b><span>Upvotes received</span></div></div><div class="public-profile-info-grid"><div class="public-profile-info"><small>LOCATION</small><b>${esc(p.location || "Not shared")}</b></div><div class="public-profile-info"><small>PRONOUNS</small><b>${esc(p.pronouns || "Not shared")}</b></div><div class="public-profile-info"><small>MEMBER SINCE</small><b>${esc(new Date(p.created_at).toLocaleDateString(undefined,{month:"long",year:"numeric"}))}</b></div><div class="public-profile-info"><small>HACKATHONS</small><b>${Number(data.hackathonCount||0)} participated</b></div></div>${p.id===currentUser.uid && !previewAsPublic && (data.followRequests||[]).length ? `<section class="member-portfolio-section"><h3>Follow requests</h3>${data.followRequests.map(r=>`<div class="profile-person-row">${socialAvatar(r.profile)}<div><b>${esc(r.profile?.display_name||"Builder")}</b><small>@${esc(r.profile?.username||"member")}</small></div><button class="btn btn-primary btn-small" data-follow-request="accept" data-follow-id="${esc(r.id)}">Accept</button><button class="btn btn-outline btn-small" data-follow-request="reject" data-follow-id="${esc(r.id)}">Decline</button></div>`).join("")}</section>` : ""}<nav class="public-profile-tabs" aria-label="Profile sections">${["posts","replies","media","likes",...(showNetworkCounts?["followers","following"]:[])].map(tab=>`<button type="button" data-profile-tab="${tab}" class="${publicProfileTab===tab?"active":""}">${tab[0].toUpperCase()+tab.slice(1)}</button>`).join("")}</nav><div class="public-profile-tab-content" id="publicProfileTabContent"></div><section class="member-portfolio-section"><div class="member-portfolio-head"><h3>Hackathon journey</h3><b>${Number(data.hackathonCount||0)} participated</b></div>${(data.hackathons||[]).map(item=>`<article class="profile-history-card"><h4>${esc(item.eventName||"Hackathon")}</h4><p>${esc([item.year,item.organizer,item.role,item.outcome].filter(Boolean).join(" · "))}</p><p>${esc(item.description||"")}</p><div class="member-links">${safeExternalLink(item.projectUrl,"Project")}${safeExternalLink(item.proofUrl,"Proof")}${safeExternalLink(item.certificateUrl,"Certificate")}${safeExternalLink(item.mediaUrl,"Media")}</div></article>`).join("") || '<p class="muted">No public hackathon details shared.</p>'}</section></div></div>`;
    $("#exitPublicProfilePreview")?.addEventListener("click", () => navigateToRoute("profile"));
    $("#publicProfileFollow")?.addEventListener("click", async () => {
      try { if (data.followStatus) await socialRequest("unfollow",{username:p.username}); else { const result=await socialRequest("follow",{username:p.username}); data.followStatus=result.status; } await loadPublicProfilePage(p.username); }
      catch(error){toast(error.message);}
    });
    $("#publicProfileMessage")?.addEventListener("click",()=>startDirectConversation({uid:p.id,displayName:p.display_name,username:p.username,avatarUrl:p.avatar_url}));
    $("#publicProfileReport")?.addEventListener("click",()=>{navigateToRoute("reports");setTimeout(()=>{$("#reportTargetType").value="user";$("#reportUsername").value=p.username;updateReportFields();},0);});
    $("#publicProfileBlock")?.addEventListener("click",async()=>{if(!(await confirmInApp(`Block @${p.username}? This hides each other's community content and removes the follow connection.`,"Block builder")))return;try{await socialRequest("block",{username:p.username});toast("Builder blocked.");navigateToRoute("posts");await loadSocialFeed({reset:true});}catch(error){toast(error.message);}});
    $("#publicProfileEdit")?.addEventListener("click",()=>openProfileEditor(false));
    host.querySelectorAll("[data-follow-request]").forEach(button=>button.addEventListener("click",async()=>{
      try{await socialRequest("follow-decision",{username:p.username,followId:button.dataset.followId,accept:button.dataset.followRequest==="accept"});await loadPublicProfilePage(p.username);}
      catch(error){toast(error.message);}
    }));
    host.querySelectorAll("[data-profile-tab]").forEach(button=>button.addEventListener("click",()=>{publicProfileTab=button.dataset.profileTab;publicProfileTabCursor=null;host.querySelectorAll("[data-profile-tab]").forEach(b=>b.classList.toggle("active",b===button));void loadPublicProfileTab(p.username,publicProfileTab,{reset:true});}));
    publicProfileTabCursor=null; await loadPublicProfileTab(p.username,publicProfileTab,{reset:true});
  } catch(error) { host.innerHTML=`<div class="empty-note">${esc(error.message)}</div>`; }
}
async function loadPublicProfileTab(username, tab, { reset = true } = {}) {
  const host=$("#publicProfileTabContent"); if(!host || publicProfileTabLoading)return;
  if(reset){publicProfileTabCursor=null;host.innerHTML='<div class="loading-card">Loading profile activity…</div>';}
  publicProfileTabLoading=true;
  try {
    const previewAsPublic = new URLSearchParams(location.search).get("preview") === "public"
      && Boolean(currentUser && publicProfile?.username && publicProfile.username.toLowerCase() === username.toLowerCase());
    const data=await socialRequest("profile-tab",{username,tab,cursor:publicProfileTabCursor,publicPreview:previewAsPublic}); const items=data.items||[];
    let markup="";
    if(tab==="followers"||tab==="following") markup=items.map(p=>`<div class="profile-person-row">${socialAvatarLink(p)}<div><b>${esc(p.display_name)}</b><small>@${esc(p.username)}</small></div><button class="btn btn-outline btn-small" type="button" data-open-social-user="${esc(p.username)}">View profile</button>${p.id!==currentUser?.uid?`<button class="btn btn-primary btn-small" type="button" data-profile-follow="${esc(p.username)}" data-follow-status="${esc(p.follow_status||"")}">${p.follow_status==="active"?"Following":p.follow_status==="pending"?"Requested":"Follow"}</button>`:""}</div>`).join("")||'<div class="empty-note">No one here yet.</div>';
    else if(tab==="replies") markup=items.map(item=>`<article class="profile-reply-card"><p>${esc(item.content)}</p><small>Commented on a post · ${esc(socialTime(item.created_at))}</small></article>`).join("")||'<div class="empty-note">No replies yet.</div>';
    else markup=items.map(renderSocialPost).join("")||'<div class="empty-note">Nothing to show in this section yet.</div>';
    if(reset)host.innerHTML=markup;else host.insertAdjacentHTML("beforeend",markup);
    publicProfileTabCursor=data.nextCursor||null;
    const oldMore=host.querySelector("[data-profile-load-more]");oldMore?.remove();
    if(publicProfileTabCursor){const more=document.createElement("button");more.type="button";more.className="btn btn-outline full";more.dataset.profileLoadMore="1";more.textContent="Load more posts";more.addEventListener("click",()=>loadPublicProfileTab(username,tab,{reset:false}));host.append(more);}
    host.querySelectorAll("[data-open-social-user]").forEach(b=>{if(b.dataset.bound)return;b.dataset.bound="1";b.onclick=()=>navigateToProfile(b.dataset.openSocialUser);});
    host.querySelectorAll("[data-profile-follow]").forEach(b=>{if(b.dataset.bound)return;b.dataset.bound="1";b.onclick=async()=>{try{if(b.dataset.followStatus)await socialRequest("unfollow",{username:b.dataset.profileFollow});else await socialRequest("follow",{username:b.dataset.profileFollow});await loadPublicProfileTab(username,tab,{reset:true});}catch(error){toast(error.message);}};});
    bindSocialPostActions(host);
  } catch(error){if(reset)host.innerHTML=`<div class="empty-note">${esc(error.message)}</div>`;else toast(error.message);}
  finally{publicProfileTabLoading=false;}
}

function updateReportFields() {
  const type=$("#reportTargetType")?.value || "site_issue";
  $("#reportUsernameWrap").hidden=type!=="user";
  $("#reportTargetIdWrap").hidden=type==="site_issue"||type==="user"||type==="other";
  const targetId=$("#reportTargetId"), username=$("#reportUsername");
  if(targetId)targetId.required=["post","comment","message"].includes(type);
  if(username)username.required=type==="user";
  if(type==="site_issue")$("#reportCategory").value="technical_issue";
}
async function submitCommunityReport(event) {
  event.preventDefault(); if(!requireAccount())return;
  const button=$("#submitCommunityReport"),message=$("#communityReportMessage"); button.disabled=true; message.textContent="Submitting securely…";
  try {
    await socialRequest("report",{targetType:$("#reportTargetType").value,targetId:$("#reportTargetId").value.trim(),targetUsername:$("#reportUsername").value.trim(),category:$("#reportCategory").value,details:$("#reportDetails").value,evidenceUrl:$("#reportEvidenceUrl").value.trim()});
    $("#communityReportForm").reset();updateReportFields();message.textContent="Report submitted. It is private to your account and will be reviewed by the HackTheta team.";await loadMyReports();
  }catch(error){message.textContent=error.message;}finally{button.disabled=false;}
}
async function loadMyReports() {
  const host=$("#myReportsList");if(!host||!currentUser)return;
  try{const data=await socialRequest("my-reports");host.innerHTML=(data.reports||[]).map(item=>`<div class="report-history-row"><div><b>${esc(item.category.replaceAll("_"," "))} · ${esc(item.target_type.replaceAll("_"," "))}</b><small>${esc(socialTime(item.created_at))} · ${esc(item.details.slice(0,160))}</small></div><span class="report-status">${esc(item.status)}</span></div>`).join("")||'<div class="empty-note">You have not submitted any reports.</div>';}
  catch(error){host.innerHTML=`<div class="empty-note">${esc(error.message)}</div>`;}
}
async function loadAdminReports() {
  const section=$("#adminReportQueue"),host=$("#adminReportsList"); if(!section||!host||!isAdminUser)return;
  section.hidden=false;
  try{
    const data=await socialRequest("admin-reports");
    host.innerHTML=(data.reports||[]).map(item=>`<article class="moderation-report-card"><div class="moderation-report-head"><b>${esc(item.category.replaceAll("_"," "))} · ${esc(item.target_type.replaceAll("_"," "))}</b><small>${esc(socialTime(item.created_at))} · ${esc(item.status)}</small></div><p>${esc(item.details)}</p>${item.evidence_url?safeExternalLink(item.evidence_url,"Evidence link"):""}<div class="moderation-report-actions"><select aria-label="Report status" data-moderation-status="${esc(item.id)}"><option value="new" ${item.status==="new"?"selected":""}>New</option><option value="reviewing" ${item.status==="reviewing"?"selected":""}>Reviewing</option><option value="resolved" ${item.status==="resolved"?"selected":""}>Resolved</option><option value="dismissed" ${item.status==="dismissed"?"selected":""}>Dismissed</option></select><input aria-label="Moderator note" data-moderation-note="${esc(item.id)}" maxlength="1000" placeholder="Internal moderator note" value="${esc(item.moderator_notes||"")}"><button class="btn btn-primary btn-small" type="button" data-moderation-save="${esc(item.id)}">Save review</button></div></article>`).join("")||'<div class="empty-note">No reports in the moderation queue.</div>';
    host.querySelectorAll("[data-moderation-save]").forEach(button=>button.addEventListener("click",async()=>{const id=button.dataset.moderationSave;const status=host.querySelector(`[data-moderation-status="${CSS.escape(id)}"]`)?.value;const moderatorNotes=host.querySelector(`[data-moderation-note="${CSS.escape(id)}"]`)?.value||"";button.disabled=true;try{await socialRequest("moderate-report",{reportId:id,status,moderatorNotes});toast("Report review saved.");await loadAdminReports();}catch(error){toast(error.message);}finally{button.disabled=false;}}));
  }catch(error){host.innerHTML=`<div class="empty-note">${esc(error.message)}</div>`;}
}
async function loadSocialNotifications(){
  const host=$("#socialNotificationFeed");if(!host||!currentUser)return;
  try{const data=await socialRequest("notifications");const items=data.notifications||[];host.innerHTML=items.map(item=>{const actor=esc(item.actor?.display_name||"A builder");const text={follow:`started following you`,follow_request:`requested to follow you`,follow_accepted:`accepted your follow request`,upvote:`upvoted your post`,downvote:`downvoted your post`,comment:`commented on your post`,mention:`mentioned you`,repost:`reposted your post`}[item.type]||"interacted with your account";return `<button type="button" class="notification-item ${item.is_read?"":"unread"}" data-social-notification="${esc(item.id)}" data-notification-post="${esc(item.post_id||"")}"><span class="notification-icon">${item.type==="follow"?"＋":"✦"}</span><span><b>${actor} ${text}</b><small>${esc(socialTime(item.created_at))}</small></span><i>${item.is_read?"SEEN":"NEW"}</i></button>`;}).join("")||'<div class="empty-note">No builder activity yet.</div>';
    host.querySelectorAll("[data-social-notification]").forEach(button=>button.addEventListener("click",async()=>{try{await socialRequest("mark-read",{ids:[button.dataset.socialNotification]});if(button.dataset.notificationPost){navigateToRoute("posts");}await loadSocialNotifications();}catch(error){toast(error.message);}}));
  }catch(error){host.innerHTML=`<div class="empty-note">${esc(error.message)}</div>`;}
}

function initSupabase() {
  if (!CONFIGURED) {
    setSystemNotice("Supabase is not configured yet. Add your Supabase project URL and publishable key in public/supabase-config.js to enable live data, registration, profiles, and chat.");
    updateEventAccessUI(); updateAiAccessUI(); renderEvents(); renderSaved(); renderPeopleEmpty(); return;
  }
  onAuthStateChanged(auth, async user => {
    currentUser = user;
    handleRoute();
    isAdminUser = Boolean(user?.app_metadata?.admin === true || user?.app_metadata?.role === "admin");
    $("#discoveryAdminPanel").hidden = !isAdminUser;
    if (isAdminUser) loadDiscoverySources();
    updateAiAccessUI();
    if (user) {
    } else {
    }
    $("#authButton").textContent = user ? "Sign out" : "Sign in";
    $("#accountButton").textContent = user ? "My workspace ↗" : "Get started ↗";
    if (!user) {
      people = []; peopleDirectoryRows = []; peopleCursor = null; peopleHasMore = false; peopleLoading = false; peopleSearchRequest += 1;
      clearTimeout(profileNudgeTimer); profileNudgeTimer = null; profileStats = null; profileStatsLoading = false; lastBuilderFeedLoadedAt = 0; builderCommentsLoaded.clear(); builderCommentsLoading.clear(); pendingBuilderVotes.clear(); if (voiceRecorder?.state === "recording") voiceRecorder.stop();
      privateProfile = null; publicProfile = null; events = []; savedIds.clear(); currentConversations=[]; currentMessages=[]; pendingChatFile = null; builderPosts=[]; builderPostVotes=[]; builderPostReposts=[]; builderPostComments=[]; builderPostSaves=[]; builderFollows=[]; hackathonHistory=[]; renderPendingChatAttachment(); renderNotificationCenter(); renderBuilderFeed(); renderHackathonHistory(); profileIsMandatory = false; hideModal("profileModal"); hideModal("eventModal");
      $("#eventModalContent").innerHTML = ""; detachRealtimeListeners(); renderSaved(); renderMyProfile(); renderProjects([]); renderConversationList([]);
      $("#chatPlaceholder").hidden = false; $("#chatActive").hidden = true; activeAiConversationId = null; currentAiMessages = []; pendingAiActions = []; updateAiAccessUI(); renderAiMessages();
      setSystemNotice(""); updateEventAccessUI(); void loadEvents(); renderEvents(); searchPeople(); handleRoute(); return;
    }
    updateEventAccessUI();
    handleRoute();
    void loadEvents();
    void loadAccountWorkspace();
  });
}

function setSystemNotice(message) {
  const old = $("#systemNotice"); if (old) old.remove();
  if (!message) return;
  const notice = document.createElement("div"); notice.id = "systemNotice"; notice.className = "system-notice wrap"; notice.textContent = message;
  $("main").prepend(notice);
}

function openAuth(mode = "signin") {
  if (!CONFIGURED) { toast("Add your Supabase Web App config first."); return; }
  setAuthMode(mode); $("#authMessage").textContent = ""; showModal("authModal");
}
function closeProfileModal() { if (profileIsMandatory) return; hideModal("profileModal"); }
function setAuthMode(mode) {
  authMode = mode;
  $("#authTitle").textContent = mode === "signup" ? "Create your builder account." : "Your next build awaits.";
  $("#authSubtitle").textContent = mode === "signup" ? "Create an account, then set up your builder profile." : "Sign in to access your builder workspace.";
  $("#authSubmit").textContent = mode === "signup" ? "Create account →" : "Sign in →";
  $("#authModeToggle").textContent = mode === "signup" ? "Already have an account? Sign in" : "Create an account";
  $("#authPassword").autocomplete = mode === "signup" ? "new-password" : "current-password";
}

async function authSubmit(event) {
  event.preventDefault();
  if (!auth || !db) return;
  const email = $("#authEmail").value.trim(); const password = $("#authPassword").value;
  const submit = $("#authSubmit");
  if (submit.disabled) return;
  const originalLabel = authMode === "signup" ? "Create account →" : "Sign in →";
  submit.disabled = true;
  submit.setAttribute("aria-busy", "true");
  submit.textContent = authMode === "signup" ? "Creating account…" : "Signing in…";
  $("#authMessage").textContent = authMode === "signup" ? "Creating your account and preparing email verification…" : "Checking your sign-in…";
  try {
    if (authMode === "signup") {
      emailVerificationGuard = true;
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      await sendEmailVerification(credential.user);
      await signOut(auth);
      $("#authMessage").textContent = "Verification email sent. Open the link in your inbox, then return here and sign in. Check Spam if it is missing.";
      setAuthMode("signin");
      return;
    }
    const credential = await signInWithEmailAndPassword(auth, email, password);
    await reload(credential.user);
    if (!credential.user.emailVerified) {
      await sendEmailVerification(credential.user).catch(()=>{});
      await signOut(auth);
      $("#authMessage").textContent = "Your email is not verified yet. We sent another verification link. Verify it, then sign in again.";
      return;
    }
    hideModal("authModal"); toast("Welcome back.");
  } catch (error) { $("#authMessage").textContent = friendlyError(error); }
  finally {
    emailVerificationGuard = false;
    submit.disabled = false;
    submit.removeAttribute("aria-busy");
    submit.textContent = authMode === "signup" ? "Create account →" : "Sign in →";
  }
}

async function googleSignIn() {
  if (!auth || !db) return;
  const button=$("#googleSignIn"); if(button.disabled)return;
  button.disabled=true; button.setAttribute("aria-busy","true"); button.textContent="Connecting to Google…";
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
    // Supabase normally redirects to Google and returns to the same page.
    // Keep the modal open until onAuthStateChanged confirms the session.
  }
  catch (error) { $("#authMessage").textContent = friendlyError(error); }
  finally { button.disabled=false; button.removeAttribute("aria-busy"); button.innerHTML='<span class="google-g">G</span> Continue with Google'; }
}

async function resetPassword() {
  const email = $("#authEmail").value.trim();
  if (!email) { $("#authMessage").textContent = "Enter your email address first."; return; }
  try { await sendPasswordResetEmail(auth, email); $("#authMessage").textContent = "Password reset email sent."; }
  catch (error) { $("#authMessage").textContent = friendlyError(error); }
}

function profileMissingEssentials(profile = publicProfile || privateProfile || {}) {
  profile = { ...(profile?.profileData || {}), ...(profile || {}) };
  const missing = [];
  if (!String(profile.displayName || currentUser?.displayName || "").trim()) missing.push("your name");
  if (!/^[A-Za-z0-9_]{3,24}$/.test(String(profile.username || "").replace(/^@/, ""))) missing.push("a username");
  if (String(profile.bio || "").trim().length < 20) missing.push("a short introduction (20+ characters)");
  const skills = Array.isArray(profile.skills) ? profile.skills : listFrom(profile.skills || "");
  if (!skills.length) missing.push("at least one skill");
  return missing;
}
function scheduleProfileNudge() {
  clearTimeout(profileNudgeTimer);
  if (!currentUser) return;
  const key = `hv-profile-nudge-${currentUser.uid}`;
  if (sessionStorage.getItem(key)) return;
  const missing = profileMissingEssentials();
  if (!missing.length) return;
  profileNudgeTimer = window.setTimeout(async () => {
    if (!currentUser || document.hidden || !profileMissingEssentials().length || !$("#appDialog")?.hidden) {
      if (currentUser && document.hidden) scheduleProfileNudge();
      return;
    }
    const stillMissing = profileMissingEssentials();
    const choice = await chooseInApp(
      "Finish the essentials on your profile",
      `A few details help teammates understand and find you: ${stillMissing.join(", ")}. You can add everything else later.`,
      [{ value: "later", label: "Not now", variant: "outline" }, { value: "complete", label: "Complete profile", variant: "primary" }]
    );
    sessionStorage.setItem(key, "shown");
    if (choice === "complete") openProfileEditor(false);
  }, 60_000);
}
async function loadProfileStats() {
  if (!currentUser || profileStatsLoading) return;
  profileStatsLoading = true;
  try {
    const result = await socialRequest("profile-stats");
    profileStats = result.stats || null;
    if (currentRouteName() === "profile") renderMyProfile();
  } catch (error) {
    console.warn("Profile activity stats unavailable", error);
    profileStats = profileStats || null;
    if (currentRouteName() === "profile") renderMyProfile();
  } finally { profileStatsLoading = false; }
}

async function loadAccountWorkspace() {
  try {
    const [snap, pubSnap] = await Promise.all([
      getDoc(doc(db, "users", currentUser.uid)),
      getDoc(doc(db, "publicProfiles", currentUser.uid))
    ]);
    privateProfile = snap.exists() ? snap.data() : null;
    let publicData = pubSnap.exists() ? pubSnap.data() : null;
    const savedProfile = privateProfile?.profileData || null;
    const shouldBePublic = evaluateProfilePublication({
      visibility: savedProfile?.profileVisibility,
      displayName: savedProfile?.displayName,
      username: savedProfile?.username
    }).canPublish;
    // Repair older/partially completed saves where the private user row exists
    // but the public directory projection was never committed.
    if (!publicData && shouldBePublic) {
      try {
        const repaired = { ...savedProfile, uid: currentUser.uid, profileVisibility: "public" };
        await setDoc(doc(db, "publicProfiles", currentUser.uid), repaired, { merge: true });
        const verify = await getDoc(doc(db, "publicProfiles", currentUser.uid));
        if (verify.exists() && verify.data()?.profileVisibility === "public") publicData = verify.data();
      } catch (repairError) {
        console.warn("Public Builder profile recovery deferred", repairError);
      }
    }
    publicProfile = publicData || savedProfile;
    renderMyProfile(); loadSettingsUI(); renderNotificationCenter();
    void loadProfileStats();
    scheduleProfileNudge();
    // Saved items and projects are not required to render the first screen.
    void loadSaved();
    hideModal("profileModal");
    profileIsMandatory = false;
    if (publicProfile?.username) void syncSocialProfile(publicProfile).catch(error => { console.warn("Could not sync the profile photo to the community feed", error); toast("Your profile is loaded, but its community photo could not sync. Save your profile again to retry."); });
    void reconcileLegacyBuilderDirectory();
    beginInboxListener();
    void loadProjects();
    void loadHackathonHistory();
    if (currentRouteName() === "feed") void loadBuilderFeed();
  } catch (error) {
    console.error("Could not load account", error); toast(friendlyError(error));
  }
}

function syncProfileVisibilityChoices(value = "public") {
  const visibility = value === "public" ? "public" : "private";
  const nativeSelect = $("#profileVisibility");
  if (nativeSelect) nativeSelect.value = visibility;
  $$('input[name="profileVisibilityChoice"]').forEach(input => {
    input.checked = input.value === visibility;
    input.closest(".profile-visibility-option")?.classList.toggle("is-selected", input.checked);
  });
}

function openProfileEditor(mandatory = false) {
  if (!requireAccount()) return;
  profileIsMandatory = false;
  const p = { ...(privateProfile || {}), ...(publicProfile || {}) };
  $("#profileName").value = p.displayName || currentUser.displayName || "";
  $("#profileUsername").value = p.username || "";
  $("#profileUsername").disabled = Boolean(p.usernameLower);
  $("#profileCollege").value = p.college || ""; $("#profileCollegeShort").value = p.collegeShort || ""; $("#profileCourse").value = p.course || "";
  $("#profileStudyLevel").value = p.studyLevel || ""; $("#profileGradYear").value = p.graduationYear || "";
  $("#profileCity").value = p.city || ""; $("#profileCountry").value = p.country || "";
  $("#profileBio").value = p.bio || ""; $("#profileStatus").value = p.statusText || ""; if($("#profilePronouns"))$("#profilePronouns").value=p.pronouns||""; if($("#profileWebsite"))$("#profileWebsite").value=p.website||p.portfolio||""; if($("#profileCover"))$("#profileCover").value=p.coverUrl||""; $("#profileSkills").value = (p.skills || []).join(", ");
  $("#profileRoles").value = (p.rolesInterested || []).join(", "); $("#profileInterests").value = (p.interests || []).join(", ");
  $("#profileAvailability").value = p.availability || "Open to opportunities"; $("#profileMode").value = p.preferredMode || "Any format";
  $("#profileAvatar").value = profileAvatarUrl(p, currentUser?.photoURL); $("#profileAvatarFile").value = ""; $("#profileAvatarPreviewWrap").hidden = !profileAvatarUrl(p, currentUser?.photoURL); if(profileAvatarUrl(p, currentUser?.photoURL)) $("#profileAvatarPreview").src = profileAvatarUrl(p, currentUser?.photoURL); $("#profileGithub").value = p.github || "";
  $("#profileLinkedin").value = p.linkedin || ""; $("#profilePortfolio").value = p.portfolio || "";
  $("#profilePhone").value = privateProfile?.phone || ""; $("#profilePhoneVisibility").value = privateProfile?.phoneVisibility || "private"; $("#profileEmailVisibility").value = privateProfile?.emailVisibility || "private"; syncProfileVisibilityChoices(privateProfile?.profileVisibility || p.profileVisibility || "public"); $("#profileLooking").value = String(p.lookingForTeam !== false);
  const storedProfileData = privateProfile?.profileData || {};
  $("#profileMessage").textContent = "";
  $("#profileModalTitle").textContent = mandatory ? "Complete your builder profile." : "Update your builder profile.";
  $("#profileModalHint").textContent = "Start with your name and username, then choose who can discover you in Step 02. Save your progress and add other details whenever you are ready.";
  $("#profileModalClose").hidden = false;
  $("#profileSignOutBtn").hidden = true;
  const steps = $$("#profileForm .profile-step");
  steps.forEach((step, index) => { step.open = index === 0 || index === 1; });
  showModal("profileModal");
}

async function uploadProfileAvatar(file) {
  if(!file || !requireAccount()) return;
  const allowed = new Set(["image/jpeg","image/png","image/webp"]);
  if(!allowed.has(file.type)){toast("Choose a JPG, PNG or WebP image.");return;}
  if(file.size>5*1024*1024){toast("Profile photos must be 5 MB or smaller.");return;}
  if(!supabaseClient){toast("Profile photo storage is not configured. Check the Supabase public key setup.");return;}
  const input=$("#profileAvatarFile"); if(input)input.disabled=true;
  try{
    const token=await currentUser.getIdToken();
    const response=await fetch("/api/profile-avatar",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${token}`},body:JSON.stringify({action:"create-upload",fileName:file.name,contentType:file.type,size:file.size})});
    const payload=await response.json().catch(()=>({})); if(!response.ok)throw new Error(payload.error||`Upload permission failed (${response.status}).`);
    const {error}=await supabaseClient.storage.from(payload.bucket).uploadToSignedUrl(payload.path,payload.token,file,{contentType:file.type,upsert:false});
    if(error)throw error;
    const publicUrl=supabaseClient.storage.from(payload.bucket).getPublicUrl(payload.path).data.publicUrl;
    $("#profileAvatar").value=publicUrl;
    $("#profileAvatarPreview").src=publicUrl; $("#profileAvatarPreviewWrap").hidden=false;
    toast("Profile photo uploaded. Save your profile to apply it.");
  }catch(error){console.error("Profile photo upload failed",error);toast(error.message||"Could not upload profile photo.");}
  finally{if(input)input.disabled=false;}
}

async function saveProfile(event) {
  event.preventDefault();
  if (!requireAccount()) return;
  const message = $("#profileMessage");
  const button = $("#saveProfileBtn");
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
  message.textContent = "Saving your progress…";
  const uid = currentUser.uid;
  const name = $("#profileName").value.trim() || currentUser.displayName || "";
  const username = $("#profileUsername").value.trim().replace(/^@/, "") || publicProfile?.username || privateProfile?.username || "";
  const usernameLower = username.toLowerCase();
  if (username && !/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
    message.textContent = "Username must be 3–24 letters, numbers, or underscores.";
    if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
    return;
  }
  const existingUsername = publicProfile?.usernameLower || privateProfile?.usernameLower;
  if (existingUsername && usernameLower && existingUsername !== usernameLower) {
    message.textContent = "Username changes are disabled in this starter release.";
    if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
    return;
  }
  const requestedVisibility = $("#profileVisibility").value || "public";
  const visibility = requestedVisibility;
  const publication = evaluateProfilePublication({ visibility, displayName: name, username });
  const canPublish = publication.canPublish;
  if (publication.reason === "identity") {
    const basicsStep = $$("#profileForm .profile-step")[0];
    if (basicsStep) basicsStep.open = true;
    message.textContent = "Add your full name and a valid 3–24 character username to publish your profile in Builders.";
    $("#profileName")?.focus();
    basicsStep?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
    return;
  }
  const skills = listFrom($("#profileSkills").value);
  const college = $("#profileCollege").value.trim();
  const course = $("#profileCourse").value.trim();
  const bio = $("#profileBio").value.trim();
  const phone = $("#profilePhone").value.trim();
  const profile = {
    uid, displayName: name, nameLower: name.toLowerCase(), username, usernameLower,
    college, collegeLower: college.toLowerCase(), collegeShort: $("#profileCollegeShort").value.trim(), collegeShortLower: $("#profileCollegeShort").value.trim().toLowerCase(),
    course, studyLevel: $("#profileStudyLevel").value, graduationYear: Number($("#profileGradYear").value) || null,
    city: $("#profileCity").value.trim(), country: $("#profileCountry").value.trim(), bio,
    statusText: String($("#profileStatus").value || "").trim().slice(0, 100),
    pronouns: String($("#profilePronouns")?.value || "").trim().slice(0, 50),
    website: validUrl($("#profileWebsite")?.value), coverUrl: validUrl($("#profileCover")?.value),
    joinedAt: privateProfile?.createdAt || publicProfile?.joinedAt || Date.now(), skills, skillsLower: normalizedList(skills.join(",")),
    rolesInterested: listFrom($("#profileRoles").value), rolesLower: normalizedList($("#profileRoles").value),
    interests: listFrom($("#profileInterests").value), interestsLower: normalizedList($("#profileInterests").value),
    courseLower: course.toLowerCase(), availability: $("#profileAvailability").value,
    preferredMode: $("#profileMode").value, avatarUrl: validUrl($("#profileAvatar").value),
    github: validUrl($("#profileGithub").value), linkedin: validUrl($("#profileLinkedin").value),
    portfolio: validUrl($("#profilePortfolio").value), website: validUrl($("#profileWebsite")?.value) || validUrl($("#profilePortfolio").value),
    lookingForTeam: $("#profileLooking").value === "true",
    publicEmail: $("#profileEmailVisibility").value === "public" ? (currentUser.email || "") : "",
    publicEmailLower: $("#profileEmailVisibility").value === "public" ? (currentUser.email || "").toLowerCase() : "",
    publicPhone: $("#profilePhoneVisibility").value === "public" ? phone : "",
    publicPhoneDigits: $("#profilePhoneVisibility").value === "public" ? phone.replace(/\D/g, "") : "",
    profileVisibility: visibility,
    hackathonsParticipatedCount: Number(publicProfile?.hackathonsParticipatedCount ?? privateProfile?.hackathonsParticipatedCount ?? 0),
    updatedAt: serverTimestamp()
  };
  const privateData = {
    email: currentUser.email || "", phone,
    profileVisibility: visibility, profileData: profile,
    displayName: name, username, usernameLower,
    college, collegeShort: profile.collegeShort, course, studyLevel: profile.studyLevel,
    phoneVisibility: $("#profilePhoneVisibility").value,
    emailVisibility: $("#profileEmailVisibility").value,
    graduationYear: profile.graduationYear, city: profile.city, country: profile.country,
    profileComplete: Boolean(name && usernameLower), updatedAt: serverTimestamp(),
    ...(privateProfile ? {} : { role: "participant", createdAt: serverTimestamp() })
  };
  try {
    const publicRef = doc(db, "publicProfiles", uid);
    await runTransaction(db, async transaction => {
      const userRef = doc(db, "users", uid);
      const userSnap = await transaction.get(userRef);
      if (usernameLower) {
        const usernameRef = doc(db, "usernames", usernameLower);
        const usernameSnap = await transaction.get(usernameRef);
        if (usernameSnap.exists() && usernameSnap.data().uid !== uid) throw new Error("USERNAME_TAKEN");
        if (!usernameSnap.exists()) transaction.set(usernameRef, { uid, createdAt: serverTimestamp() });
      }
      const savedPrivate = { ...privateData };
      if (userSnap.exists()) delete savedPrivate.role;
      transaction.set(userRef, savedPrivate, { merge: true });
      if (canPublish) transaction.set(publicRef, profile, { merge: true });
      else transaction.delete(publicRef);
    });
    // Verify the public directory projection before reporting a successful
    // public save. This catches RLS/schema problems instead of silently hiding
    // the member after the private account record has been saved.
    if (canPublish) {
      const publishedSnap = await getDoc(publicRef);
      const published = publishedSnap.exists() ? publishedSnap.data() : null;
      if (!published || published.uid !== uid || published.profileVisibility !== "public") {
        throw new Error("Your account details were saved, but your public Builder profile could not be confirmed. Check the publicProfiles database permissions and try again.");
      }
    }
    const authUpdates = { displayName: name, photoURL: profile.avatarUrl || "" };
    await updateAuthProfile(currentUser, authUpdates).catch(error => console.warn("Auth profile metadata could not be refreshed", error));
    privateProfile = { ...(privateProfile || {}), ...privateData, profileComplete: Boolean(name && usernameLower) };
    publicProfile = profile;
    profileIsMandatory = false;
    clearTimeout(profileNudgeTimer);
    if (currentUser) sessionStorage.setItem(`hv-profile-nudge-${currentUser.uid}`, "saved");
    hideModal("profileModal");
    renderMyProfile();
    void loadProfileStats();
    beginInboxListener();
    void loadProjects();
    void loadHackathonHistory();
    // Sync visibility to the social profile table for both public and private
    // changes; otherwise an older public social record could remain discoverable.
    let socialProfileSyncFailed = false;
    if (username) {
      try { await syncSocialProfile(profile); }
      catch (syncError) { socialProfileSyncFailed = true; console.error("Community profile sync failed", syncError); }
    }
    if (socialProfileSyncFailed) {
      toast("Your profile was saved, but the community feed photo could not sync. Check your connection and save once more.");
    } else if (canPublish) {
      // Refresh the directory immediately if it is open; also warm the list so
      // it is current when the member navigates there next.
      if (currentRouteName() === "people") void searchPeople();
      toast("Your profile is published in the Builders directory.");
    } else {
      toast("Your profile is saved privately. Choose Public any time to appear in Builders.");
    }
  } catch (error) {
    console.error(error);
    message.textContent = friendlyError(error);
  } finally {
    if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
  }
}

async function loadDiscoverySources() {
  if (!db || !isAdminUser) return;
  try {
    const snap = await getDocs(query(collection(db, "discoverySources"), limit(500)));
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const host = $("#discoverySourcesList");
    host.innerHTML = rows.length ? rows.map(source => {
      const lastRun = tsMillis(source.lastRunAt);
      const health = source.lastError ? `Error: ${source.lastError}` : source.lastWarning ? `Warning: ${source.lastWarning} · ${Number(source.lastItemCount || 0)} fetched` : lastRun ? `Last checked ${new Date(lastRun).toLocaleString()} · ${Number(source.lastItemCount || 0)} fetched · ${Number(source.lastPublishedCount || 0)} published` : "Waiting for first discovery run";
      const address = source.feedUrl || source.sourceUrl || "Managed connector";
      return `<div class="discovery-source-row"><div><b>${esc(source.name || "Opportunity source")}</b><small>${esc(source.platform || source.type || "RSS")} · ${esc(address)}</small><small class="source-health ${source.lastError ? "has-error" : ""}">${esc(health)}</small></div>${source.type === "rss" ? `<label class="source-toggle"><input type="checkbox" data-source-toggle="${esc(source.id)}" ${source.enabled ? "checked" : ""}> Enabled</label>` : `<span class="source-managed-label">Managed</span>`}</div>`;
    }).join("") : '<p class="muted">No sources connected yet. Add an approved public RSS feed below.</p>';
    host.querySelectorAll("[data-source-toggle]").forEach(input => input.addEventListener("change", async () => {
      try { await httpsCallable(functions, "setDiscoverySourceEnabled")({ id: input.dataset.sourceToggle, enabled: input.checked }); toast("Source setting updated."); }
      catch (error) { input.checked = !input.checked; toast(friendlyError(error)); }
    }));
  } catch (error) { $("#discoverySourcesList").textContent = friendlyError(error); }
}
async function addDiscoverySource(event) {
  event.preventDefault();
  if (!isAdminUser || !functions) return;
  const name = $("#discoverySourceName").value.trim(); const feedUrl = $("#discoveryFeedUrl").value.trim();
  const category = $("#discoverySourceCategory")?.value || "";
  const button = $("#addDiscoverySourceBtn"); button.disabled = true;
  try {
    await httpsCallable(functions, "addDiscoverySource")({ name, feedUrl, category, autoPublish: true });
    $("#discoverySourceForm").reset(); toast("RSS source connected. It will be checked on the next run."); await loadDiscoverySources();
  } catch (error) { toast(friendlyError(error)); }
  finally { button.disabled = false; }
}
async function runDiscoveryManually() {
  if (!isAdminUser || !functions) return;
  const button = $("#runDiscoveryBtn"); button.disabled = true; button.textContent = "Discovering…";
  try {
    const result = await httpsCallable(functions, "runDiscoveryNow")({});
    const data = result.data || {};
    $("#discoveryStatus").textContent = `Checked ${data.sourceCount || 0} sources · fetched ${data.fetched || 0} items · published/updated ${data.published || 0} listings · ${data.errors?.length || 0} source errors.`;
    await loadEvents({ forceRefresh: true }); await loadDiscoverySources();
  } catch (error) { $("#discoveryStatus").textContent = friendlyError(error); }
  finally { button.disabled = false; button.textContent = "Run discovery now ↻"; }
}

function stopExploreArtworkRotation() {
  if (exploreArtworkTimer) window.clearInterval(exploreArtworkTimer);
  exploreArtworkTimer = null;
}
function setExploreArtwork(index) {
  const scenes = $$("[data-explore-scene]");
  if (!scenes.length) return;
  exploreArtworkIndex = ((index % scenes.length) + scenes.length) % scenes.length;
  scenes.forEach((image, itemIndex) => {
    const active = itemIndex === exploreArtworkIndex;
    image.classList.toggle("is-active", active);
    image.fetchPriority = active ? "high" : "low";
  });
}
function startExploreArtworkRotation() {
  const scenes = $$("[data-explore-scene]");
  if (!scenes.length || exploreArtworkTimer) return;
  scenes.forEach(image => {
    image.loading = "eager";
    image.decoding = "async";
    // Keep all four compact local WebP scenes ready so each 3-second swap is clean.
    if (image.complete) return;
    image.fetchPriority = image.dataset.exploreScene === "0" ? "high" : "low";
  });
  setExploreArtwork(0);
  exploreArtworkTimer = window.setInterval(() => setExploreArtwork(exploreArtworkIndex + 1), 3000);
}
function formatExploreEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "Calculating…";
  if (seconds < 1.5) return "Almost ready";
  if (seconds < 60) return `About ${Math.ceil(seconds)} sec`;
  const mins = Math.floor(seconds / 60), secs = Math.ceil(seconds % 60);
  return `About ${mins}m ${secs}s`;
}
function updateExploreLoaderProgress(loaded, total, meta = {}) {
  exploreProgressSnapshot = { loaded: Number(loaded) || 0, total: Number(total || meta.estimatedTotal) || null, meta };
  const elapsedMs = Math.max(Number(meta.elapsedMs) || 0, exploreProgressStartedAt ? Date.now() - exploreProgressStartedAt : 0);
  const estimate = exploreProgressSnapshot.total;
  const done = meta.done === true;
  let percent = done ? 100 : estimate ? Math.min(99, Math.floor((exploreProgressSnapshot.loaded / estimate) * 100)) : 0;
  if (!done) percent = Math.max(exploreLastPercent, percent);
  exploreLastPercent = percent;

  const percentNode = $("#exploreLoaderPercent");
  const etaNode = $("#exploreLoaderEta");
  const progressNode = $("#exploreLoaderProgress");
  const countNode = $("#exploreLoaderCount");
  const track = $("#exploreLoaderTrack");
  const bar = $("#exploreLoaderBar");
  if (percentNode) percentNode.textContent = `${percent}%`;
  if (track) track.setAttribute("aria-valuenow", String(percent));
  if (bar) bar.style.width = `${percent}%`;
  if (countNode) countNode.textContent = estimate
    ? `${exploreProgressSnapshot.loaded.toLocaleString()} / ~${estimate.toLocaleString()} OPPORTUNITIES`
    : `${exploreProgressSnapshot.loaded.toLocaleString()} OPPORTUNITIES LOADED`;

  const elapsedSeconds = elapsedMs / 1000;
  const rate = elapsedSeconds >= 0.8 && exploreProgressSnapshot.loaded > 0
    ? exploreProgressSnapshot.loaded / elapsedSeconds : 0;
  const remaining = estimate && rate > 0
    ? Math.max(0, estimate - exploreProgressSnapshot.loaded) / rate : null;
  if (etaNode) etaNode.textContent = done ? "Ready" : formatExploreEta(remaining);
  if (progressNode) progressNode.textContent = done ? "100% · COMPLETE DIRECTORY READY" : estimate ? "ESTIMATED INDEX PROGRESS" : "COUNTING OPPORTUNITIES";
}
function resetExploreLoaderProgress() {
  exploreProgressStartedAt = Date.now();
  exploreLastPercent = 0;
  exploreProgressSnapshot = { loaded: 0, total: null, meta: {} };
  updateExploreLoaderProgress(0, null, { elapsedMs: 0 });
}
function setExploreLoading(mode, status = "Preparing your opportunity index", detail = "Loading every opportunity before opening the complete Explore directory.") {
  exploreLoadingMode = mode;
  const layer = $("#exploreLoadingScreen"), content = $("#opportunitiesContent"), title = $("#exploreLoadingStatus"), copy = $("#exploreLoadingDetail"), retry = $("#retryExploreLoad");
  if (!layer || !content) return;
  const ready = mode === "ready";
  layer.hidden = ready;
  content.hidden = !ready;
  if (title) title.textContent = status;
  if (copy) copy.textContent = detail;
  if (retry) retry.hidden = mode !== "error";
  layer.classList.toggle("is-error", mode === "error");
  layer.classList.toggle("is-loading", mode === "loading");
  const progress = $("#exploreLoaderProgress");
  if (progress && mode === "error") progress.textContent = "CONNECTION NEEDS ATTENTION";
  else if (progress && ready) progress.textContent = "100% · COMPLETE DIRECTORY READY";
  if (mode === "loading" && currentRouteName() === "opportunities") {
    if (!exploreProgressStartedAt) resetExploreLoaderProgress();
    startExploreArtworkRotation();
    updateExploreLoaderProgress(exploreProgressSnapshot.loaded, exploreProgressSnapshot.total, exploreProgressSnapshot.meta);
  } else if (mode !== "loading") {
    stopExploreArtworkRotation();
    if (mode === "ready") updateExploreLoaderProgress(events.length, events.length, { done: true, elapsedMs: Date.now() - (exploreProgressStartedAt || Date.now()) });
  }
}

// A lightweight live clock gives the Explore loading scene a changing, cinematic detail.
let exploreClockTimer = null;
function startExploreLoaderClock() {
  const clock = $("#exploreLoaderClock");
  if (!clock || exploreClockTimer) return;
  const update = () => {
    const now = new Date();
    clock.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    if (exploreLoadingMode === "loading" && currentRouteName() === "opportunities") {
      updateExploreLoaderProgress(exploreProgressSnapshot.loaded, exploreProgressSnapshot.total, exploreProgressSnapshot.meta);
    }
  };
  update();
  exploreClockTimer = window.setInterval(update, 1000);
}
startExploreLoaderClock();

function updateEventAccessUI() {
  // Public opportunity discovery is intentionally available before sign-in.
  const homeContent = $("#homeEventsContent"); const homeGate = $("#homeEventsSignInGate");
  const directoryContent = $("#opportunitiesContent"); const directoryGate = $("#opportunitiesSignInGate");
  if (homeContent) homeContent.hidden = false;
  if (homeGate) homeGate.hidden = true;
  if (directoryContent) directoryContent.hidden = !opportunityIndexReady;
  if (directoryGate) directoryGate.hidden = true;
}

function canonicalOpportunityUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:") return "";
    url.hash = "";
    [...url.searchParams.keys()].forEach(key => { if (/^(utm_|fbclid|gclid|ref$|source$)/i.test(key)) url.searchParams.delete(key); });
    url.searchParams.sort();
    return url.toString().replace(/\/$/, "").toLowerCase();
  } catch { return ""; }
}
function normalizeOpportunityText(value) {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function reliableOpportunityOrganizer(event) {
  const organizer = normalizeOpportunityText(event.organizer);
  const source = normalizeOpportunityText(event.sourceName || event.sourcePlatform);
  return organizer && !["source publisher", "organiser not listed", "organizer not listed", "unknown", source].includes(organizer) ? organizer : "";
}
function sameOpportunityIdentity(a, b) {
  if (!a || !b || eventCategoryValue(a) !== eventCategoryValue(b)) return false;
  const urlsA = [a.sourceUrl, a.officialEventUrl, a.officialRegistrationUrl].map(canonicalOpportunityUrl).filter(Boolean);
  const urlsB = new Set([b.sourceUrl, b.officialEventUrl, b.officialRegistrationUrl].map(canonicalOpportunityUrl).filter(Boolean));
  if (urlsA.some(url => urlsB.has(url))) return true;
  const aTitle = normalizeOpportunityText(a.title), bTitle = normalizeOpportunityText(b.title);
  if (!aTitle || aTitle !== bTitle) return false;
  const orgA = reliableOpportunityOrganizer(a), orgB = reliableOpportunityOrganizer(b);
  if (orgA && orgB && orgA === orgB) return true;
  const dateKeys = ["registrationDeadline", "startAt", "endAt"];
  const closeDate = dateKeys.some(key => {
    const left = tsMillis(a[key]), right = tsMillis(b[key]);
    return left > 0 && right > 0 && Math.abs(left - right) <= 72 * 60 * 60 * 1000;
  });
  const locA = normalizeOpportunityText(a.location || a.city), locB = normalizeOpportunityText(b.location || b.city);
  const sameLocation = Boolean(locA && locB && locA !== "online" && locB !== "online" && (locA === locB || locA.includes(locB) || locB.includes(locA)));
  return closeDate && sameLocation;
}
function opportunityQualityScore(event) {
  return (event.verificationStatus === "verified" ? 100 : 0)
    + (event.officialRegistrationUrl ? 20 : 0) + (event.officialEventUrl ? 10 : 0)
    + (event.registrationDeadline ? 8 : 0) + (event.organizer ? 5 : 0)
    + (event.eligibility ? 4 : 0) + (event.prize || event.prizePool ? 3 : 0)
    + Math.min(10, Array.isArray(event.sourceRecords) ? event.sourceRecords.length : 0)
    + Math.min(5, Math.floor(tsMillis(event.updatedAt || event.ingestedAt) / 86400000 / 30));
}
function deduplicateVisibleOpportunities(records) {
  const sorted = [...records].sort((a,b) => opportunityQualityScore(b) - opportunityQualityScore(a));
  const unique = [], byUrl = new Map(), byTitle = new Map();
  for (const record of sorted) {
    const urls = [record.sourceUrl, record.officialEventUrl, record.officialRegistrationUrl].map(canonicalOpportunityUrl).filter(Boolean);
    const titleKey = `${eventCategoryValue(record)}|${normalizeOpportunityText(record.title)}`;
    const urlDuplicate = urls.some(url => {
      const existing = byUrl.get(url);
      return existing && eventCategoryValue(existing) === eventCategoryValue(record);
    });
    const titleCandidates = byTitle.get(titleKey) || [];
    const titleDuplicate = titleCandidates.some(existing => sameOpportunityIdentity(record, existing));
    if (urlDuplicate || titleDuplicate) continue;
    unique.push(record);
    urls.forEach(url => byUrl.set(url, record));
    if (!byTitle.has(titleKey)) byTitle.set(titleKey, []);
    byTitle.get(titleKey).push(record);
  }
  return unique;
}

const OPPORTUNITY_CACHE_KEY = "hacktheta-opportunities-cache-v4-public";
const OPPORTUNITY_CACHE_DB = "hacktheta-opportunity-index-v1";
const OPPORTUNITY_CACHE_TTL = 10 * 60 * 1000;
let opportunityCacheDbPromise = null;
function openOpportunityCacheDB() {
  if (!("indexedDB" in window)) return Promise.reject(new Error("IndexedDB is unavailable."));
  if (opportunityCacheDbPromise) return opportunityCacheDbPromise;
  opportunityCacheDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(OPPORTUNITY_CACHE_DB, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("catalogues")) database.createObjectStore("catalogues", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opportunityCacheDbPromise = null; reject(request.error || new Error("Could not open the opportunity cache.")); };
    request.onblocked = () => { opportunityCacheDbPromise = null; reject(new Error("The opportunity cache is blocked by another tab.")); };
  });
  return opportunityCacheDbPromise;
}
async function readOpportunityCache({ allowStale = false } = {}) {
  let cached = null;
  try {
    const database = await openOpportunityCacheDB();
    cached = await new Promise((resolve, reject) => {
      const transaction = database.transaction("catalogues", "readonly");
      const request = transaction.objectStore("catalogues").get("public-opportunities");
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Could not read the opportunity cache."));
    });
  } catch {}
  if (!cached) {
    try { cached = JSON.parse(localStorage.getItem(OPPORTUNITY_CACHE_KEY) || "null"); } catch {}
  }
  if (!cached?.complete || !Array.isArray(cached.records) || !Number.isFinite(cached.savedAt)) return null;
  const age = Date.now() - cached.savedAt;
  if (age < 0 || (allowStale ? age > 7 * 24 * 60 * 60 * 1000 : age >= OPPORTUNITY_CACHE_TTL)) return null;
  return { records: cached.records, stale: age >= OPPORTUNITY_CACHE_TTL };
}
async function writeOpportunityCache(records) {
  const payload = { key: "public-opportunities", complete: true, savedAt: Date.now(), records };
  try {
    const database = await openOpportunityCacheDB();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction("catalogues", "readwrite");
      transaction.objectStore("catalogues").put(payload);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Could not save the opportunity cache."));
      transaction.onabort = () => reject(transaction.error || new Error("Opportunity cache transaction was aborted."));
    });
    try { localStorage.removeItem(OPPORTUNITY_CACHE_KEY); } catch {}
    return true;
  } catch (error) {
    // Keep a compatibility fallback for browsers where IndexedDB is blocked.
    try {
      const fallback = { complete: true, savedAt: payload.savedAt, records };
      const serialized = JSON.stringify(fallback);
      if (serialized.length < 3_700_000) localStorage.setItem(OPPORTUNITY_CACHE_KEY, serialized);
      else console.warn("The catalogue is larger than localStorage allows; the IndexedDB cache could not be written.", error);
      return serialized.length < 3_700_000;
    } catch (fallbackError) {
      console.warn("The complete opportunity index could not be cached; it will still work for this visit.", fallbackError);
      return false;
    }
  }
}
function isPublicOpportunity(event) {
  // Older imported listings may predate the visibility field. The database
  // public-read policy treats a missing visibility as public; mirror that here.
  const visibility = String(event?.visibility ?? "public").trim().toLowerCase();
  return visibility === "public";
}
function isActiveOpportunity(event, now = Date.now()) {
  const status = String(event.status || "").trim().toLowerCase();
  if (["expired", "completed", "cancelled", "canceled", "closed", "ended", "archived"].includes(status)) return false;
  const deadline = tsMillis(event.registrationDeadline);
  const eventEnd = tsMillis(event.endAt);
  if (deadline && deadline < now) return false;
  if (eventEnd && eventEnd < now) return false;
  return true;
}
function sortOpportunityFeed(records) {
  // One complete, stable in-memory sequence means every filter and reveal uses
  // the same source order; no later page can insert random cards above it.
  return records.sort((a, b) => tsMillis(b.firstSeenAt || b.ingestedAt || b.createdAt)
    - tsMillis(a.firstSeenAt || a.ingestedAt || a.createdAt)
    || String(a.id || "").localeCompare(String(b.id || "")));
}
function setOpportunityFiltersBusy(busy) {
  const filters = $("#opportunityFilters");
  if (!filters) return;
  filters.classList.toggle("is-indexing", Boolean(busy));
  filters.setAttribute("aria-busy", String(Boolean(busy)));
  filters.querySelectorAll("input, select, button").forEach(control => { control.disabled = Boolean(busy); });
}
function displayOpportunityRecords(records, { render = true, visibleCount = OPPORTUNITY_BATCH_SIZE } = {}) {
  const loaded = records.filter(event => isPublicOpportunity(event) && isActiveOpportunity(event));
  events = deduplicateVisibleOpportunities(loaded);
  sortOpportunityFeed(events);
  opportunityHasMore = false;
  allEventsVisible = Math.min(events.length, Math.max(OPPORTUNITY_BATCH_SIZE, Number(visibleCount) || OPPORTUNITY_BATCH_SIZE));
  populateEventFilterOptions();
  const count = $("#opportunityLoadedNumber");
  if (count) count.textContent = events.length.toLocaleString();
  if (render) { renderEvents(); renderSaved(); }
}
function updateOpportunityPager(list = filteredEvents()) {
  const pager = $("#eventPagination");
  const button = $("#loadMoreEvents");
  if (!pager || !button) return;
  const remaining = Math.max(0, list.length - allEventsVisible);
  const loading = eventsLoadInProgress && !opportunityIndexReady;
  pager.hidden = !(remaining > 0 || loading);
  button.disabled = loading || remaining <= 0;
  button.hidden = remaining <= 0 && !loading;
  button.setAttribute("aria-busy", String(loading));
  button.textContent = loading ? "Loading the full opportunity index…" : remaining > 0
    ? `Show next ${Math.min(OPPORTUNITY_BATCH_SIZE, remaining)} opportunities · ${remaining.toLocaleString()} left`
    : "All matching opportunities shown";
}
async function loadEvents({ forceRefresh = false } = {}) {
  if (eventsLoadInProgress) return;
  const grid = $("#eventGrid");
  // Public catalogue reads do not require an account; personal saves still do.
  if (!db) {
    if (grid) grid.innerHTML = '<div class="loading-card">Connect Supabase to load real opportunities. No sample events are bundled with this website.</div>';
    if ($("#eventGridAll")) $("#eventGridAll").innerHTML = '<div class="loading-card">Connect Supabase to load the live opportunity directory.</div>';
    setExploreLoading("error", "The opportunity index is not connected", "Add the public Supabase web configuration and apply the public catalogue read policy, then retry.");
    return;
  }
  updateEventAccessUI();
  // Lock the loader before the asynchronous cache lookup so route/visibility
  // events cannot start two full catalogue downloads at the same time.
  eventsLoadInProgress = true;
  const visibleBeforeLoad = events.length ? Math.max(OPPORTUNITY_BATCH_SIZE, allEventsVisible) : OPPORTUNITY_BATCH_SIZE;
  let cached = await readOpportunityCache({ allowStale: true }).catch(error => {
    console.warn("Could not read the saved opportunity index; refreshing from the catalogue.", error);
    return null;
  });
  if (forceRefresh && !cached && events.length) cached = { records: events, stale: true };
  // Do not let an empty or fully expired cache suppress the first live batch.
  // v4 also invalidates v23.4 caches that were created with the old strict
  // visibility filter and could therefore be incomplete.
  if (cached && !cached.records.some(event => isPublicOpportunity(event) && isActiveOpportunity(event))) cached = null;
  if (cached) {
    opportunityIndexReady = true;
    setExploreLoading("ready");
    setOpportunityFiltersBusy(false);
    displayOpportunityRecords(cached.records, { visibleCount: visibleBeforeLoad });
    const hint = $("#allOpportunityHint");
    if (hint) hint.textContent = `${cached.stale ? "Saved index · refreshing in background" : "Complete local index"} · ${events.length.toLocaleString()} active opportunities. Search and filters are available immediately.`;
  } else {
    opportunityIndexReady = false;
    resetExploreLoaderProgress();
    setExploreLoading("loading", "Discovering your next big opportunity.", "Loading and organising the complete opportunity directory. Explore opens only after every batch has finished.");
    setOpportunityFiltersBusy(true);
    if (grid) grid.innerHTML = "";
    if ($("#eventGridAll")) $("#eventGridAll").innerHTML = "";
    allEventsVisible = visibleBeforeLoad;
  }

  let catalogueComplete = Boolean(cached);
  const hint = $("#allOpportunityHint");
  if (hint && !cached) hint.textContent = "The complete directory is loading. Search and filters unlock when all opportunities are ready.";
  updateOpportunityPager();
  try {
    const snapshot = await getAllDocs(query(
      collection(db, "hackathons"),
      orderBy("__createdAt", "desc")
    ), {
      // Read 1,000-row ranges in parallel. No partial batch is rendered: the
      // directory remains hidden until getAllDocs confirms the final short page.
      pageSize: 1000,
      concurrency: 5,
      timeoutMs: 48000,
      retries: 2,
      onProgress: (loaded, total, meta) => {
        if (cached) return;
        updateExploreLoaderProgress(loaded, total, meta || {});
      }
    });
    const records = (snapshot.docs || []).map(docSnap => {
      const data = docSnap.data();
      return { id: docSnap.id, ...data, firstSeenAt: data.firstSeenAt || data.ingestedAt || docSnap.__cursorCreatedAt || data.createdAt };
    });
    displayOpportunityRecords(records, { visibleCount: Math.max(visibleBeforeLoad, allEventsVisible) });
    catalogueComplete = true;
    opportunityIndexReady = true;
    updateExploreLoaderProgress(records.length, records.length, { done: true, elapsedMs: Date.now() - exploreProgressStartedAt });
    setExploreLoading("ready");
    setOpportunityFiltersBusy(false);
    void writeOpportunityCache(events);
    if (hint) hint.textContent = `Complete local index · ${events.length.toLocaleString()} active opportunities. Search and every filter now run instantly without another request.`;
  } catch (error) {
    console.error("Complete opportunity index read failed", error);
    const stale = cached?.complete && Array.isArray(cached.records) && cached.records.length
      ? cached.records
      : (() => { try { const value = JSON.parse(localStorage.getItem(OPPORTUNITY_CACHE_KEY) || "null"); return value?.complete && Array.isArray(value.records) ? value.records : null; } catch { return null; } })();
    if (stale?.length) {
      displayOpportunityRecords(stale, { visibleCount: visibleBeforeLoad });
      opportunityIndexReady = true;
      setExploreLoading("ready", "Showing your saved opportunity index", "The latest refresh could not complete, so the last complete local catalogue is available.");
      setOpportunityFiltersBusy(false);
      if (hint) hint.textContent = `Showing the last complete local index · ${events.length.toLocaleString()} active opportunities. Live refresh failed.`;
      toast("Live refresh failed. Your last complete opportunity index is available offline.");
    } else {
      opportunityIndexReady = false;
      setOpportunityFiltersBusy(true);
      const timedOut = /took too long|timed out/i.test(String(error?.message || ""));
      setExploreLoading("error", timedOut ? "The directory is taking longer than expected" : "We couldn't load the complete opportunity directory", timedOut ? "The catalogue request was stopped after 48 seconds so Explore would not stay stuck indefinitely. Check your connection and Supabase availability, then retry the full index." : "No partial listings have been shown. Check the public catalogue read policy for both anon and authenticated roles, then retry the full load.");
      if (hint) hint.textContent = "The public opportunity directory could not be loaded. Confirm that the public catalogue read policy includes anon and authenticated roles, then retry.";
    }
  } finally {
    eventsLoadInProgress = false;
    lastOpportunityRefreshAt = Date.now();
    if (opportunityIndexReady) {
      setOpportunityFiltersBusy(false);
      setExploreLoading("ready");
      if (hint) hint.textContent = `Complete local index · ${events.length.toLocaleString()} active opportunities. Search and filters now run locally.`;
      renderEvents();
    }
    updateOpportunityPager();
  }
}
function showMoreOpportunities() {
  // A fresh cached index stays usable while its background refresh is running.
  if (!opportunityIndexReady) return;
  const before = allEventsVisible;
  const list = filteredEvents();
  const available = list.length;
  allEventsVisible = Math.min(before + OPPORTUNITY_BATCH_SIZE, available);
  renderEvents({ append: true, previousVisible: before });
  renderSaved();
  updateOpportunityPager(list);
  if (allEventsVisible <= before && available) toast("You are viewing every matching opportunity.");
}

function eventCategoryValue(event) {
  const raw = String(event.category || event.opportunityType || event.type || "").toLowerCase();
  if (["hackathon","bootcamp","course","certification","coding-event","case-competition","internship","scholarship","fellowship","grant","research","competition","volunteering"].includes(raw)) return raw;
  const text = `${event.title || ""} ${event.summary || ""} ${(event.tags || []).join(" ")}`.toLowerCase();
  if (/\binternship\b|summer intern|winter intern/.test(text)) return "internship";
  if (/\bscholarship\b|bursary|tuition waiver/.test(text)) return "scholarship";
  if (/\bfellowship\b/.test(text)) return "fellowship";
  if (/\bgrant\b|seed funding/.test(text)) return "grant";
  if (/research assistant|research opportunity|research programme|research program/.test(text)) return "research";
  if (/volunteer opportunity|volunteering programme|volunteering program/.test(text)) return "volunteering";
  if (/\bcompetition\b|innovation challenge|student contest/.test(text)) return "competition";
  if (/boot ?camp|accelerator programme|developer intensive/.test(text)) return "bootcamp";
  if (/certif(?:ication|ied)|credential exam/.test(text)) return "certification";
  if (/online course|course enrollment|self.?paced course|learning path|mooc/.test(text)) return "course";
  if (/case competition|case study challenge|business case/.test(text)) return "case-competition";
  if (/hackathon|hack-a-thon/.test(text)) return "hackathon";
  if (/code jam|coding contest|programming contest|ctf|capture the flag|developer meetup|tech conference|open source sprint|code challenge/.test(text)) return "coding-event";
  return "other";
}
function eventModeValue(event) {
  const value = String(event.mode || event.format || "").toLowerCase();
  if (value.includes("hybrid")) return "Hybrid";
  if (value.includes("online") || value.includes("virtual") || value.includes("remote")) return "Online";
  if (value.includes("in-person") || value.includes("in person") || value.includes("offline")) return "In-person";
  const text = `${event.summary || ""} ${event.location || ""}`.toLowerCase();
  if (/online|virtual|remote/.test(text)) return "Online";
  if (/in person|in-person|offline|on.?site/.test(text)) return "In-person";
  return "Not specified";
}
function populateEventFilterOptions() {
  const setOptions = (selector, values, label) => {
    const el = $(selector); if (!el) return;
    const selected = el.value || "all";
    el.innerHTML = `<option value="all">${label}</option>` + values.filter(Boolean).sort((a,b) => a.localeCompare(b)).map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
    if ([...el.options].some(o => o.value === selected)) el.value = selected;
  };
  setOptions("#eventCountry", [...new Set(events.map(e => e.country || "").filter(Boolean))], "All event countries");
  setOptions("#eventRegion", [...new Set(events.map(e => e.region || e.state || "").filter(Boolean))], "All regions");
  setOptions("#eventTrack", [...new Set(events.flatMap(e => e.tracks || e.tags || []))], "All tracks");
  setOptions("#eventSource", [...new Set(events.flatMap(e => [e.sourceName, e.sourcePlatform].filter(Boolean)))], "All sources");
}
function filteredEvents() {
  const get = (id, fallback = "all") => $(id)?.value ?? fallback;
  const term = get("#eventSearch", "").trim().toLowerCase();
  const skill = get("#eventSkill", "").trim().toLowerCase();
  const category = get("#eventCategory"); const mode = get("#eventMode"); const track = get("#eventTrack");
  const country = get("#eventCountry"); const region = get("#eventRegion"); const level = get("#eventLevel");
  const cost = get("#eventCost"); const deadlineFilter = get("#eventDeadline"); const source = get("#eventSource");
  const eligibilityFilter = get("#eventEligibility");
  const now = Date.now();
  const searchScores = term ? new Map() : null;
  let list = events.filter(event => {
    if (event.status === "expired") return false;
    const categoryValue = eventCategoryValue(event);
    const eventMode = eventModeValue(event);
    const eventCountry = String(event.country || "").toLowerCase();
    const eventRegion = String(event.region || event.state || "").toLowerCase();
    const eligibilityText = String(event.eligibility || "").toLowerCase();
    const eligibleCountries = Array.isArray(event.eligibleCountries) ? event.eligibleCountries.map(v => String(v).toLowerCase()) : [];
    const eligibilityScope = event.isWorldwide === true || /worldwide|open to (?:all|everyone)|global eligibility|any country/.test(eligibilityText) ? "worldwide"
      : (eligibleCountries.length ? (eligibleCountries.includes("india") ? "india" : "country-specific")
      : (/india(?:n)? (?:students|residents|citizens)|only.*india|india-based|eligible in india/.test(eligibilityText) ? "india"
      : (/only (?:residents|citizens)|must be (?:a )?resident|country-specific|restricted to/.test(eligibilityText) ? "country-specific" : "unknown")));
    const searchScore = term ? discoverySearchScore(event, term) : 1;
    if (searchScores) searchScores.set(event, searchScore);
    const trackMatch = track === "all" || (event.tracks || event.tags || []).some(t => String(t).toLowerCase() === track.toLowerCase());
    const deadline = tsMillis(event.registrationDeadline);
    const costText = `${event.summary || ""} ${event.description || ""} ${event.price || ""}`;
    const explicitlyFree = event.isFree === true || /\bfree (?:to enter|registration|entry)\b|\bno (?:registration )?fee\b|₹\s*0(?:\.00)?|\$\s*0(?:\.00)?/i.test(costText);
    const explicitlyPaid = event.isFree === false || /\bpaid (?:entry|registration)\b|\bregistration fee\b|\bentry fee\b|\btuition fee\b/i.test(costText);
    return searchScore > 0
      && (!skill || opportunityMatchesSkill(event, skill))
      && (category === "all" || categoryValue === category)
      && (mode === "all" || eventMode.toLowerCase() === mode.toLowerCase())
      && trackMatch
      && (source === "all" || opportunityMatchesPlatform(event, source))
      && (country === "all" || eventCountry === country.toLowerCase())
      && (region === "all" || eventRegion === region.toLowerCase())
      && (eligibilityFilter === "all" || eligibilityScope === eligibilityFilter || (eligibilityFilter === "india" && eligibilityScope === "worldwide"))
      && (level === "all" || String(event.level || "Open to all").toLowerCase() === level.toLowerCase())
      && (cost === "all" || (cost === "free" ? explicitlyFree : explicitlyPaid))
      && (deadlineFilter === "all" || (deadlineFilter === "open" ? !deadline : deadline && deadline >= now && deadline <= now + Number(deadlineFilter)*86400000));
  });
  const sort = get("#eventSort");
  if (term) list.sort((a,b) => searchScores.get(b) - searchScores.get(a));
  if (!term && sort === "deadline") list.sort((a,b) => (tsMillis(a.registrationDeadline) || Number.MAX_SAFE_INTEGER) - (tsMillis(b.registrationDeadline) || Number.MAX_SAFE_INTEGER));
  if (!term && sort === "newest") sortOpportunityFeed(list);
  if (!term && sort === "prize") list.sort((a,b) => (Number(b.prizePool) || 0) - (Number(a.prizePool) || 0));
  if (!term && sort === "title") list.sort((a,b) => String(a.title||"").localeCompare(String(b.title||"")));
  return list;
}
function dateLabel(value) {
  const ms = tsMillis(value);
  if (!ms) return "Not provided";
  const date = new Date(ms);
  const options = {day:"numeric",month:"short",year:"numeric"};
  if (date.getUTCHours() || date.getUTCMinutes() || date.getUTCSeconds()) {
    options.hour = "numeric"; options.minute = "2-digit";
  }
  return date.toLocaleString(undefined, options);
}
function opportunityCard(event, index) {
  const deadlineMs = tsMillis(event.registrationDeadline);
  const deadlineText = deadlineMs ? (deadlineMs < Date.now() ? "Deadline passed" : `Closes ${dateLabel(event.registrationDeadline)}`) : "Deadline not listed";
  const categoryValue = eventCategoryValue(event);
  const prize = ["course", "bootcamp", "certification", "internship", "scholarship", "fellowship", "grant", "research"].includes(categoryValue)
    ? (event.isFree === true ? "Free learning" : (event.price || "Check provider details"))
    : (event.prize || (Number(event.prizePool) > 0 ? `${esc(event.currency || "")} ${Number(event.prizePool).toLocaleString()}` : "Prize details not listed"));
  const organizer = event.organizer || event.sourceName || "Organiser not listed";
  const cat = eventCategoryValue(event).replace("-"," ");
  const mode = eventModeValue(event);
  const place = event.location || [event.city,event.region,event.country].filter(Boolean).join(", ") || (mode === "Online" ? "Online / remote" : "Location not listed");
  const track = (event.tracks || event.tags || []).slice(0,2).join(" · ");
  const sourceCredit = event.sourceName === "Brabble.ai" ? ' · via <a href="https://brabble.ai/" target="_blank" rel="noopener noreferrer">Brabble.ai</a>' : (event.sourceName && event.organizer ? ` · via ${esc(event.sourceName)}` : "");
  const cover = validUrl(event.bannerImage || event.coverImage || event.imageUrl || event.image || event.thumbnailUrl);
  const bannerStyle = cover ? ` style="background-image:linear-gradient(90deg,rgba(9,14,28,.86),rgba(9,14,28,.24)),url('${esc(cover)}');background-size:cover;background-position:center"` : "";
  return `<article class="event-card opportunity-card" data-opportunity-card="${esc(event.id)}"><div class="event-banner b${(index%3)+1}"${bannerStyle}><span class="tag">${esc(cat)}</span><span class="tag">${esc(mode)}</span><img class="opportunity-kyzept-mark" src="/kyzept-ai-logo-white.png" alt="Kyzept.ai" loading="lazy"></div><div class="event-body"><div class="event-source">${esc(organizer)}${sourceCredit}</div><h3>${esc(event.title || "Untitled opportunity")}</h3><p class="event-desc">${esc(event.summary || "Open the original organiser listing for its full details.")}</p><div class="event-facts"><span>◎ ${esc(place)}</span>${track ? `<span>✦ ${esc(track)}</span>` : ""}<span>◷ ${esc(deadlineText)}</span></div><div class="event-bottom"><span class="event-prize">${esc(prize)}</span><div class="event-actions"><button class="save-btn" data-save="${esc(event.id)}">${savedIds.has(event.id)?"♥ Saved":"♡ Save"}</button><button class="save-btn" data-share-opportunity="${esc(event.id)}">↗ Share</button><button class="register-btn" data-view-event="${esc(event.id)}">Read details ↗</button></div></div></div></article>`;
}
function renderLearningCatalog() {
  const panel = $("#learningCatalog");
  if (!panel) return;
  const category = $("#eventCategory")?.value || "all";
  if (panel.parentElement?.closest("[hidden]") || panel.dataset.renderedCategory === category) return;
  const configs = {
    hackathon: {
      eyebrow: "HACKATHON SOURCES", tag: "OFFICIAL DIRECTORIES", title: "Discover hackathons across more platforms.",
      intro: "Browse organiser platforms around the world. HackTheta imports available public feeds; other directories open directly so you can check current registration and eligibility.",
      providers: [
        ["Unstop", "India-focused hackathons, competitions, quizzes, hiring challenges and campus events.", "https://unstop.com/hackathons", "Public listing connector · India"],
        ["Devfolio", "Student and community hackathons, especially across India and Web3 communities.", "https://devfolio.co/hackathons", "Public listing connector"],
        ["Devpost", "Global online and in-person hackathons from companies, universities and communities.", "https://devpost.com/hackathons", "Public listing connector"],
        ["Major League Hacking", "University hackathons and student builder programmes.", "https://mlh.io/seasons/2026/events", "Official season directory"],
        ["HackerEarth", "Company, developer and recruiting hackathons.", "https://www.hackerearth.com/challenges/", "Public listing connector"],
        ["DoraHacks", "Global innovation, Web3, AI and open-source hackathons.", "https://dorahacks.io/hackathon", "Browse organiser listings"],
        ["ETHGlobal", "Ethereum ecosystem hackathons, build weeks and developer events.", "https://ethglobal.com/events", "Browse organiser listings"],
        ["Hack Club", "Student-led hackathons, coding events and maker programmes.", "https://hackathons.hackclub.com/", "Student community directory"],
        ["Lablab.ai", "AI-focused hackathons, challenges and collaborative build events.", "https://lablab.ai/event", "Browse organiser listings"],
        ["Hack2skill", "Technology innovation challenges, hackathons and student programmes.", "https://hack2skill.com/", "Browse organiser listings"],
        ["AngelHack", "Global developer hackathons and innovation programmes.", "https://angelhack.com/", "Browse organiser listings"],
        ["Brabble.ai", "Aggregated hackathon listings from multiple public competition platforms.", "https://brabble.ai/", "Attributed RSS source connected to HackTheta"]
      ]
    },
    "case-competition": {
      eyebrow: "CASE COMPETITION SOURCES", tag: "CHALLENGE DIRECTORIES", title: "Find business and innovation challenges.",
      intro: "Case competitions can have team, university, region and degree restrictions. Always confirm the official rules before applying.",
      providers: [
        ["Unstop", "Business case studies, strategy competitions, quizzes and innovation challenges.", "https://unstop.com/competitions", "Public platform"],
        ["Brabble.ai", "Aggregated student case competitions and open challenges.", "https://brabble.ai/", "Attributed public RSS feed connected"],
        ["Kaggle Competitions", "Data science, machine learning and business problem competitions.", "https://www.kaggle.com/competitions", "Official competition directory"],
        ["HackerEarth", "Company-sponsored problem-solving and technical challenges.", "https://www.hackerearth.com/challenges/", "Official challenge directory"],
        ["Devpost", "Innovation challenges and sponsored build competitions.", "https://devpost.com/hackathons", "Official hackathon directory"]
      ]
    },
    "coding-event": {
      eyebrow: "CODING CONTEST SOURCES", tag: "LIVE COMPETITION DIRECTORIES", title: "Find your next coding challenge.",
      intro: "Browse programming contests, algorithm rounds, CTFs and data competitions. The Codeforces public contest API is also imported into HackTheta.",
      providers: [
        ["Codeforces", "Competitive programming rounds and algorithm contests.", "https://codeforces.com/contests", "Public API connector"],
        ["CodeChef", "Rated contests, Starters and practice competitions.", "https://www.codechef.com/contests", "Official contest directory"],
        ["LeetCode", "Weekly and biweekly programming contests.", "https://leetcode.com/contest/", "Official contest directory"],
        ["AtCoder", "Beginner, regular and grand programming contests.", "https://atcoder.jp/contests/", "Official contest directory"],
        ["HackerRank", "Skills-based programming contests and challenges.", "https://www.hackerrank.com/contests", "Official contest directory"],
        ["Kaggle", "Machine learning, analytics and data-science competitions.", "https://www.kaggle.com/competitions", "Official competition directory"],
        ["CTFtime", "Capture-the-flag cybersecurity competitions worldwide.", "https://ctftime.org/event/list/", "Community event directory"],
        ["Codingame", "Programming competitions, bot challenges and developer games.", "https://www.codingame.com/contests", "Official contest directory"],
        ["Brabble.ai", "Aggregated coding contests from multiple platforms.", "https://brabble.ai/", "Attributed public RSS source connected"]
      ]
    },
    course: {
      eyebrow: "COURSE CATALOGUES", tag: "OFFICIAL PROVIDERS", title: "Explore coding and technology courses.",
      intro: "Browse a wider set of course libraries. Some courses are free to audit while certificates, graded work or guided programmes may cost extra; confirm details with the provider.",
      providers: [
        ["openHPI", "Computer science, data, AI and digital technology courses from HPI.", "https://open.hpi.de/courses", "Public dated course feed connected to HackTheta"],
        ["Coursera", "University and industry courses, guided projects and professional certificates.", "https://www.coursera.org/browse", "Official course catalogue"],
        ["edX", "University-level computer science, engineering and professional courses.", "https://www.edx.org/search", "Official course catalogue"],
        ["SWAYAM", "India's national online course platform from universities and institutions.", "https://swayam.gov.in/explorer", "India · Official catalogue"],
        ["NPTEL", "Engineering, science, management and technology courses from IITs and IISc.", "https://nptel.ac.in/", "India · Official catalogue"],
        ["freeCodeCamp", "Free web development, Python, data and computer science curriculum.", "https://www.freecodecamp.org/learn/", "Free learning platform"],
        ["MIT OpenCourseWare", "Free course materials from MIT subjects and departments.", "https://ocw.mit.edu/", "Open educational resources"],
        ["Harvard CS50", "Computer science and programming courses from Harvard.", "https://cs50.harvard.edu/", "Official course collection"],
        ["Microsoft Learn", "Role-based learning paths for cloud, AI, developer and data skills.", "https://learn.microsoft.com/training/", "Official learning paths"],
        ["Google Skills", "Hands-on labs and learning paths for cloud, AI and Google technologies.", "https://www.skills.google/", "Official learning catalogue"],
        ["AWS Skill Builder", "Cloud, AI, architecture and developer learning resources.", "https://skillbuilder.aws/", "Official learning catalogue"],
        ["IBM SkillsBuild", "Digital, AI, cybersecurity and professional skills learning.", "https://skillsbuild.org/", "Free learning resources available"],
        ["Cisco Networking Academy", "Networking, cybersecurity, programming and IT learning.", "https://www.netacad.com/", "Official learning platform"],
        ["Kaggle Learn", "Short practical courses in Python, ML, SQL and data science.", "https://www.kaggle.com/learn", "Free micro-courses"],
        ["FutureLearn", "Online courses and microcredentials from universities and organisations.", "https://www.futurelearn.com/", "Official course catalogue"],
        ["Class Central", "Search engine and directory for online courses from many providers.", "https://www.classcentral.com/", "Course discovery directory"],
        ["Udacity", "Technology courses and career-focused nanodegree programmes.", "https://www.udacity.com/courses/all", "Official course catalogue"],
        ["Codecademy", "Interactive programming courses, skill paths and career paths.", "https://www.codecademy.com/catalog", "Coding-focused catalogue"]
      ]
    },
    bootcamp: {
      eyebrow: "BOOTCAMP & FELLOWSHIP SOURCES", tag: "PROGRAMME DIRECTORIES", title: "Explore coding bootcamps and builder programmes.",
      intro: "Compare eligibility, cohort dates, outcomes, refund policies and fees carefully. Provider catalogues may include paid programmes and region-specific availability.",
      providers: [
        ["CodePath", "College-focused technical courses and career preparation programmes.", "https://www.codepath.org/courses", "Student programmes"],
        ["MLH Fellowship", "Remote collaborative software engineering fellowship programmes.", "https://fellowship.mlh.io/", "Fellowship · application windows vary"],
        ["Masai School", "India-based technology and career programmes.", "https://www.masaischool.com/", "India · Provider catalogue"],
        ["Scaler", "Software engineering, data science and technology learning programmes.", "https://www.scaler.com/", "India · Provider catalogue"],
        ["Coding Ninjas", "Programming, data science and software development courses.", "https://www.codingninjas.com/", "India · Provider catalogue"],
        ["GeeksforGeeks", "Structured coding, DSA, interview preparation and development courses.", "https://www.geeksforgeeks.org/courses/", "India · Course catalogue"],
        ["Le Wagon", "Full-stack web development and data bootcamps.", "https://www.lewagon.com/", "Global · Cohort availability varies"],
        ["Ironhack", "Web development, UX/UI and data bootcamps.", "https://www.ironhack.com/", "Global · Provider catalogue"],
        ["General Assembly", "Software engineering, data and product career programmes.", "https://generalassemb.ly/education", "Global · Provider catalogue"],
        ["Springboard", "Mentor-supported software, data and cybersecurity programmes.", "https://www.springboard.com/", "Online · Provider catalogue"],
        ["CareerFoundry", "Online technology and UX career-change programmes.", "https://careerfoundry.com/", "Online · Provider catalogue"],
        ["App Academy", "Software engineering bootcamp and coding curriculum.", "https://www.appacademy.io/", "Online · Provider catalogue"],
        ["Recurse Center", "Self-directed programming retreat and developer community.", "https://www.recurse.com/", "Fellowship-style programme"]
      ]
    },
    certification: {
      eyebrow: "CERTIFICATION CATALOGUES", tag: "OFFICIAL CREDENTIALS", title: "Find recognised technology credentials.",
      intro: "Distinguish a course-completion certificate from an exam-based professional certification. Check exam fees, renewal rules and prerequisites on the issuer's website.",
      providers: [
        ["Microsoft Credentials", "Azure, security, data, AI and Microsoft role-based credentials.", "https://learn.microsoft.com/credentials/", "Official issuer"],
        ["AWS Certification", "Cloud practitioner, architect, developer, operations and specialty exams.", "https://aws.amazon.com/certification/", "Official issuer"],
        ["Google Cloud Credentials", "Cloud, data, machine learning and infrastructure credentials.", "https://cloud.google.com/learn/certification", "Official issuer"],
        ["Cisco Certifications", "Networking, cybersecurity, automation and enterprise credentials.", "https://www.cisco.com/site/us/en/learn/training-certifications/certifications/index.html", "Official issuer"],
        ["IBM Training", "AI, data, cloud and enterprise technology learning and credentials.", "https://www.ibm.com/training/", "Official issuer"],
        ["CompTIA", "Vendor-neutral IT, cybersecurity, networking and infrastructure certifications.", "https://www.comptia.org/certifications", "Official issuer"],
        ["Coursera Certificates", "Professional certificate programmes from universities and companies.", "https://www.coursera.org/professional-certificates", "Provider catalogue"],
        ["edX Certificates", "Verified course certificates and professional programmes.", "https://www.edx.org/certificates", "Provider catalogue"]
      ]
    }
  };
  const config = configs[category];
  panel.dataset.renderedCategory = category;
  panel.hidden = !config;
  if (!config) return;
  $("#learningCatalogEyebrow").textContent = config.eyebrow;
  $("#learningCatalogTitle").textContent = config.title;
  $("#learningCatalogIntro").textContent = config.intro;
  $("#learningCatalogTag").textContent = config.tag;
  $("#learningProviderGrid").innerHTML = config.providers.map(([name, description, url, note]) =>
    `<article class="learning-provider-card"><div class="learning-provider-mark">${esc(name.slice(0,1))}</div><div class="learning-provider-copy"><h3>${esc(name)}</h3><p>${esc(description)}</p><small>${esc(note)}</small><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Browse provider ↗</a></div></article>`
  ).join("");
}

function bindOpportunityGridActions(grid) {
  if (!grid || grid.dataset.actionsBound === "true") return;
  grid.dataset.actionsBound = "true";
  grid.addEventListener("click", event => {
    const save = event.target.closest("[data-save]");
    if (save && grid.contains(save)) { saveEvent(save.dataset.save); return; }
    const view = event.target.closest("[data-view-event]");
    if (view && grid.contains(view)) { viewEvent(view.dataset.viewEvent); return; }
    const share = event.target.closest("[data-share-opportunity]");
    if (share && grid.contains(share)) shareOpportunity(share.dataset.shareOpportunity);
  });
}
function renderEvents({ append = false, previousVisible = 0 } = {}) {
  const list = filteredEvents();
  renderLearningCatalog();
  const preview = $("#eventGrid"); const full = $("#eventGridAll");
  const previewVisible = preview && !preview.closest("[hidden]");
  const fullVisible = full && !full.closest("[hidden]");
  const category = $("#eventCategory")?.value || "all";
  const selectedType = category === "all" ? "all opportunity types" : ($("#eventCategory")?.selectedOptions?.[0]?.textContent || category);
  const loadedNumber = $("#opportunityLoadedNumber");
  if (loadedNumber) loadedNumber.textContent = events.length.toLocaleString();
  const resultType = $("#opportunityResultType");
  if (resultType) resultType.textContent = `${list.length.toLocaleString()} ${selectedType.toLowerCase()} matching current filters`;
  if (previewVisible) {
    const homeList = events.filter(event => isActiveOpportunity(event)).slice(0, 4);
    $("#homeOpportunityCount").textContent = `${events.length.toLocaleString()} opportunities loaded · ${list.length.toLocaleString()} match current filters`;
    preview.innerHTML = homeList.length ? homeList.map(opportunityCard).join("") : `<div class="loading-card">${db ? (events.length ? "No active opportunities are available right now. Explore the full directory for more." : "No opportunities have been published yet. New discoveries will appear here automatically.") : "Connect Supabase to load the live opportunity feed."}</div>`;
    bindOpportunityGridActions(preview);
  }
  if (fullVisible) {
    const shown = list.slice(0, allEventsVisible);
    $("#allOpportunityCount").textContent = `${list.length.toLocaleString()} matching ${selectedType} · ${events.length.toLocaleString()} active opportunities loaded`;
    $("#allOpportunityHint").textContent = list.length
      ? `Showing ${shown.length.toLocaleString()} of ${list.length.toLocaleString()} matches. All ${events.length.toLocaleString()} active records are already loaded; search and filters are instant.`
      : "No opportunities match these filters. Try clearing one or more filters.";
    const existingIds = [...full.querySelectorAll("[data-opportunity-card]")].map(card => card.dataset.opportunityCard);
    const canAppend = append && existingIds.length === previousVisible
      && existingIds.every((id, index) => id === String(shown[index]?.id || ""));
    if (canAppend) {
      const nextCards = shown.slice(previousVisible);
      if (nextCards.length) full.insertAdjacentHTML("beforeend", nextCards.map((event, index) => opportunityCard(event, previousVisible + index)).join(""));
    } else {
      full.innerHTML = shown.length ? shown.map(opportunityCard).join("") : `<div class="loading-card">${events.length ? "No opportunities match these filters." : "No public opportunities are available yet."}</div>`;
    }
    updateOpportunityPager(list);
    bindOpportunityGridActions(full);
  }
}

function shareOpportunity(eventId) {
  const event = events.find(row => row.id === eventId); if (!event) return;
  const url = validUrl(event.officialRegistrationUrl || event.officialEventUrl || event.sourceUrl) || `${location.origin}/opportunities`;
  const place = event.location || [event.city,event.region || event.state,event.country].filter(Boolean).join(", ");
  const prize = event.prize || (Number(event.prizePool) > 0 ? `${event.currency || ""} ${event.prizePool}`.trim() : "");
  const details = [
    ["Organiser", event.organizer || event.sourceName], ["Type", eventCategoryValue(event).replace(/-/g," ")],
    ["Format", eventModeValue(event)], ["Location", place], ["Deadline", event.registrationDeadline ? dateLabel(event.registrationDeadline) : ""],
    ["Starts", event.startAt ? dateLabel(event.startAt) : ""], ["Prize", prize],
    ["Tracks", (event.tracks || event.tags || []).slice(0,4).join(", ")], ["Eligibility", event.eligibility]
  ].filter(([,value]) => value && String(value).trim() && String(value) !== "Not specified").slice(0, 6).map(([label,value]) => ({ label, value: String(value).slice(0,100) }));
  const desc = String(event.summary || event.description || "Explore the official opportunity details on HackTheta.").slice(0, 500);
  openShareMenu({ type: "opportunity", title: event.title || "HackTheta opportunity", description: desc, details, sourceName: event.sourceName || event.sourcePlatform || event.organizer || "Official organiser", url, hackthetaUrl: `${location.origin}/opportunities`, sourceId: event.id, visibility: "public" });
}
function viewEvent(eventId) {
  const event = events.find(e => e.id === eventId); if (!event) { toast("This opportunity is not in the loaded index yet. Refresh the directory and try again."); return; }
  const cat = eventCategoryValue(event).replace("-"," ");
  const rows = [
    ["Opportunity type",cat], ["Organiser",event.organizer || event.sourceName], ["Country",event.country],
    ["Region / state",event.region || event.state], ["City",event.city], ["Location",event.location],
    ["Format",eventModeValue(event)], ["Track",(event.tracks || []).join(", ")],
    ["Skills / technologies",(event.skills || event.technologies || []).join(", ")], ["Level",event.level],
    ["Course provider",event.courseProvider], ["Course language",event.courseLanguage], ["Instructor",event.courseInstructor],
    ["Team size",event.teamSize], ["Prize",event.prize || (Number(event.prizePool)>0 ? `${event.currency||""} ${event.prizePool}` : "")],
    ["Registration deadline",dateLabel(event.registrationDeadline)], ["Event start",dateLabel(event.startAt)],
    ["Event end",dateLabel(event.endAt)], ["Eligibility",event.eligibility], ["Cost",event.isFree === true ? "Free" : event.price || "Not listed"],
    ["Source",event.sourceName || event.sourcePlatform], ["Source attribution",event.attributionText], ["Verification",event.verificationStatus || "Source attributed"]
  ].filter(([,v]) => v !== null && v !== undefined && String(v).trim() && String(v) !== "Not provided");
  const fullDescription = event.description || event.summary || "The source did not provide a longer description. Open the organiser listing for current requirements and details.";
  const url = validUrl(event.officialRegistrationUrl || event.officialEventUrl || event.sourceUrl);
  const detailCover = validUrl(event.bannerImage || event.coverImage || event.imageUrl || event.image || event.thumbnailUrl);
  const detailStyle = detailCover ? ` style="background-image:linear-gradient(100deg,rgba(8,13,25,.94),rgba(8,13,25,.64)),url('${esc(detailCover)}');background-size:cover;background-position:center"` : "";
  $("#eventModalContent").innerHTML = `<div class="event-detail-hero"${detailStyle}><div class="event-detail-brand"><img src="/kyzept-ai-logo-white.png" alt="Kyzept.ai"><span>OPPORTUNITY SPOTLIGHT · HACKTHETA</span></div><span class="detail-category">${esc(cat)}</span><span class="detail-status">${esc(event.verificationStatus || "Source attributed")}</span><h2 id="eventModalTitle">${esc(event.title || "Opportunity details")}</h2><p>${esc(event.organizer || event.sourceName || "Organiser not listed")}</p></div><div class="event-detail-description"><h3>About this opportunity</h3><p>${esc(fullDescription)}</p></div><div class="event-detail-grid">${rows.map(([k,v])=>`<div class="event-detail-fact"><small>${esc(k)}</small><strong>${esc(v)}</strong></div>`).join("")}</div><div class="event-detail-actions"><button class="btn btn-outline" data-save="${esc(event.id)}">${savedIds.has(event.id)?"♥ Saved":"♡ Save opportunity"}</button><button class="btn btn-outline" id="shareEventDetailBtn" type="button">↗ Share</button>${url ? `<a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open organiser / registration page ↗</a>` : ""}</div><small class="event-source-disclaimer">Details are based on the connected source and may change. Confirm requirements and deadlines on the organiser's page.</small>`;
  $("#eventModalContent [data-save]").onclick = () => saveEvent(event.id);
  $("#shareEventDetailBtn").onclick = () => shareOpportunity(event.id);
  showModal("eventModal");
}

async function loadSaved() {
  savedIds.clear();
  if (db && currentUser) {
    try { const snap = await getDocs(collection(db, "users", currentUser.uid, "savedEvents")); snap.forEach(d => savedIds.add(d.id)); }
    catch (error) { console.warn("Saved events unavailable", error); }
  }
  renderSaved(); renderEvents(); renderNotificationCenter(); notifyUpcomingDeadlines();
}
async function saveEvent(eventId) {
  if (!requireAccount()) return;
  const ref = doc(db, "users", currentUser.uid, "savedEvents", eventId);
  try {
    if (savedIds.has(eventId)) { await deleteDoc(ref); savedIds.delete(eventId); toast("Removed from your shortlist."); }
    else { await setDoc(ref, { eventId, savedAt: serverTimestamp() }); savedIds.add(eventId); toast("Saved to your shortlist."); }
    renderSaved(); renderEvents(); renderNotificationCenter(); notifyUpcomingDeadlines();
    return true;
  } catch (error) { toast(friendlyError(error)); return false; }
}
function renderSaved() {
  $("#savedCount").textContent = `${savedIds.size} SAVED`;
  const savedEvents = events.filter(e => savedIds.has(e.id));
  const preview = $("#savedPreview");
  if (!preview) return;
  preview.classList.toggle("saved-event-grid", Boolean(savedEvents.length));
  preview.innerHTML = savedEvents.length ? savedEvents.map(opportunityCard).join("") : `<div class="loading-card">${currentUser ? "Your saved opportunities will appear here when you bookmark an event." : "Sign in to save and revisit opportunities."}</div>`;
  preview.querySelectorAll("[data-save]").forEach(button => button.addEventListener("click", () => saveEvent(button.dataset.save)));
  preview.querySelectorAll("[data-view-event]").forEach(button => button.addEventListener("click", () => viewEvent(button.dataset.viewEvent)));
  preview.querySelectorAll("[data-share-opportunity]").forEach(button => button.addEventListener("click", () => shareOpportunity(button.dataset.shareOpportunity)));
}

function renderPeopleEmpty() {
  $("#peopleGrid").innerHTML = '<div class="loading-card">Connect Supabase and create a profile to begin discovering teammates.</div>';
  const more = $("#loadMorePeopleBtn"); if (more) more.hidden = true;
}
function searchPeople(loadMore = false) {
  clearTimeout(peopleSearchTimer);
  const term = $("#peopleSearch").value.trim().toLowerCase().replace(/^@/, "");
  const role = $("#peopleRole").value;
  const lookingOnly = $("#lookingForTeamOnly").checked;
  const requestKey = `${term}|${role}|${lookingOnly ? "1" : "0"}`;
  if (loadMore && (requestKey !== peopleSearchKey || !peopleHasMore || peopleLoading)) return;
  if (!loadMore) {
    peopleSearchKey = requestKey;
    peopleCursor = null;
    peopleHasMore = false;
    peopleDirectoryRows = [];
    people = [];
  }
  const requestId = ++peopleSearchRequest;
  const pageSize = 48;
  $("#peopleResultCount").textContent = loadMore ? `Loading more builders…` : "Searching public builder profiles…";
  const moreButton = $("#loadMorePeopleBtn");
  if (moreButton) { moreButton.hidden = true; moreButton.disabled = true; }
  peopleSearchTimer = setTimeout(async () => {
    if (!db) { renderPeopleEmpty(); return; }
    peopleLoading = true;
    try {
      let snapshots = [];
      if (!term) {
        const constraints = [orderBy("updatedAt", "desc")];
        if (loadMore && peopleCursor) constraints.push(startAfter(peopleCursor));
        constraints.push(limit(pageSize));
        const page = await getDocs(query(collection(db, "publicProfiles"), ...constraints));
        snapshots = [page];
        peopleCursor = page.docs.at(-1) || (loadMore ? peopleCursor : null);
        peopleHasMore = page.docs.length === pageSize;
      } else {
        const prefixes = ["usernameLower", "nameLower", "collegeLower", "collegeShortLower", "courseLower", "publicEmailLower"];
        const requests = prefixes.map(field => getDocs(query(collection(db, "publicProfiles"), orderBy(field), startAt(term), endAt(term + "\uf8ff"), limit(40))));
        requests.push(getDocs(query(collection(db, "publicProfiles"), where("skillsLower", "array-contains", term), limit(40))));
        requests.push(getDocs(query(collection(db, "publicProfiles"), where("interestsLower", "array-contains", term), limit(40))));
        const phoneDigits = term.replace(/\D/g, "");
        if (phoneDigits.length >= 7) requests.push(getDocs(query(collection(db, "publicProfiles"), orderBy("publicPhoneDigits"), startAt(phoneDigits), endAt(phoneDigits + "\uf8ff"), limit(40))));
        snapshots = await Promise.all(requests);
        peopleHasMore = false;
        peopleCursor = null;
      }
      if (requestId !== peopleSearchRequest) return;
      const incoming = new Map();
      snapshots.forEach(snap => snap.docs.forEach(d => incoming.set(d.id, { uid: d.id, ...d.data() })));
      if (!term && loadMore) {
        const merged = new Map(peopleDirectoryRows.map(profile => [profile.uid, profile]));
        incoming.forEach((profile, uid) => merged.set(uid, profile));
        peopleDirectoryRows = [...merged.values()];
      } else {
        peopleDirectoryRows = [...incoming.values()];
      }
      people = peopleDirectoryRows.filter(profile => profile.uid !== currentUser?.uid);
      if (role !== "all") people = people.filter(profile => (profile.rolesInterested || []).some(value => String(value).toLowerCase() === role.toLowerCase()));
      if (lookingOnly) people = people.filter(profile => profile.lookingForTeam === true);
      if (term) {
        const digits = term.replace(/\D/g, "");
        people = people.filter(profile => [profile.displayName, profile.username, profile.college, profile.collegeShort, profile.course, profile.publicEmail, profile.publicPhone, profile.bio, ...(profile.skills || []), ...(profile.rolesInterested || []), ...(profile.interests || [])].join(" ").toLowerCase().includes(term)
          || (digits.length >= 7 && String(profile.publicPhoneDigits || "").startsWith(digits)));
      }
      renderPeople();
      if (moreButton) {
        moreButton.hidden = Boolean(term) || !peopleHasMore;
        moreButton.disabled = false;
      }
    } catch (error) {
      if (requestId !== peopleSearchRequest) return;
      console.error("People search failed", error);
      $("#peopleResultCount").textContent = "Could not search profiles. Check your Supabase database rules and indexes.";
      $("#peopleGrid").innerHTML = '<div class="loading-card">Profile search is temporarily unavailable.</div>';
      if (moreButton) { moreButton.hidden = true; moreButton.disabled = false; }
    } finally {
      if (requestId === peopleSearchRequest) peopleLoading = false;
    }
  }, loadMore ? 0 : 220);
}
function overlapScore(profile) {
  if (!publicProfile) return 0;
  const mine = new Set([...(publicProfile.skillsLower || []), ...(publicProfile.interests || []).map(x => x.toLowerCase())]);
  const theirs = [...(profile.skillsLower || []), ...(profile.interests || []).map(x => x.toLowerCase())];
  return theirs.filter(x => mine.has(x)).length + Math.min(4, Number(profile.hackathonsParticipatedCount || 0) * 0.35);
}
function renderPeople() {
  const grid = $("#peopleGrid"); const role = $("#peopleRole").value; const lookingOnly = $("#lookingForTeamOnly").checked;
  const sorted = [...people].sort((a,b) => overlapScore(b) - overlapScore(a));
  $("#peopleResultCount").textContent = `${sorted.length} builder${sorted.length === 1 ? "" : "s"}${peopleHasMore ? " shown — more available" : " found"}`;
  if (!sorted.length) { grid.innerHTML = '<div class="loading-card">No public profiles match your search yet. Try another skill or keyword.</div>'; return; }
  grid.innerHTML = sorted.map(p => `<article class="person-card"><div class="person-top"><div class="avatar">${profileAvatarUrl(p) ? `<img src="${esc(profileAvatarUrl(p))}" alt="" loading="lazy" referrerpolicy="no-referrer">` : esc(initials(p.displayName))}</div><div class="person-title"><h3>${esc(p.displayName || "HackTheta member")}</h3><span>@${esc(p.username || "member")}</span></div>${p.lookingForTeam ? '<span class="open-pill">Open to team</span>' : ""}</div><p class="person-college">${esc([p.course, p.college].filter(Boolean).join(" · ") || "Education not listed")}</p><p class="person-bio">${esc(p.bio || "This builder has not added a bio yet.")}</p>${Number(p.hackathonsParticipatedCount || 0) ? `<span class="builder-experience-chip">✦ ${Number(p.hackathonsParticipatedCount)} hackathons</span>` : ""}<div class="skill-tags">${(p.skills || []).slice(0,5).map(s => `<span>${esc(s)}</span>`).join("")}</div><div class="person-bottom"><small>${esc(p.availability || "Availability not listed")}</small><div class="person-actions"><button class="save-btn" data-view-member="${esc(p.uid)}">View profile</button><button class="register-btn" data-message-member="${esc(p.uid)}">Chat</button><button class="save-btn" data-contact-member="${esc(p.uid)}" ${p.publicEmail || p.publicPhone ? "" : "disabled"}>Contact</button></div></div></article>`).join("");
  grid.querySelectorAll("[data-view-member]").forEach(b => b.onclick = () => viewMember(b.dataset.viewMember));
  grid.querySelectorAll("[data-message-member]").forEach(b => b.onclick = () => { const p = people.find(x => x.uid === b.dataset.messageMember); if (p) startDirectConversation(p); });
  grid.querySelectorAll("[data-contact-member]").forEach(b => b.onclick = () => {
    const p = people.find(x => x.uid === b.dataset.contactMember);
    if (!p) return;
    if (p.publicEmail) location.href = `mailto:${p.publicEmail}`;
    else if (p.publicPhone) location.href = `tel:${String(p.publicPhone).replace(/[^+\\d]/g,"")}`;
    else toast("This member has not shared contact details. You can message them instead.");
  });
}
async function viewMember(uid) {
  if (!db || !uid) return;
  try {
    const snap = await getDoc(doc(db, "publicProfiles", uid));
    if (snap.exists() && snap.data()?.username) { navigateToProfile(snap.data().username); return; }
    if (!currentUser) { openAuth(); return; }
    const result = await socialRequest("profile-by-id", { userId: uid });
    if (result.profile?.username) navigateToProfile(result.profile.username);
    else toast("This builder has not completed a community profile yet.");
  } catch (error) { toast(friendlyError(error)); }
}

function detachRealtimeListeners() {
  if (stopInboxListener) stopInboxListener(); if (stopMessageListener) stopMessageListener(); if (stopTypingListener) stopTypingListener();
  stopInboxListener = null; stopMessageListener = null; stopTypingListener = null; activeConversationId = null; activeConversation = null;
}
function inboxCacheKey(uid = currentUser?.uid) { return uid ? `hv-inbox-cache-v1:${uid}` : ""; }
function messagesCacheKey(conversationId, uid = currentUser?.uid) { return uid && conversationId ? `hv-messages-cache-v1:${uid}:${conversationId}` : ""; }
function cacheConversationMessages(conversationId = activeConversationId) {
  const key = messagesCacheKey(conversationId);
  if (!key || !Array.isArray(currentMessages)) return;
  try { sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), messages: currentMessages })); } catch {}
}
function beginInboxListener() {
  if (!currentUser || !db) return;
  try {
    const cached = JSON.parse(sessionStorage.getItem(inboxCacheKey()) || "null");
    if (cached?.savedAt && Date.now() - cached.savedAt < 24 * 60 * 60 * 1000 && Array.isArray(cached.conversations)) {
      currentConversations = cached.conversations;
      renderConversationList(currentConversations);
    }
  } catch {}
  if (stopInboxListener) stopInboxListener();
  const inboxQuery = query(collection(db, "conversations"), where("participants", "array-contains", currentUser.uid), limit(100));
  stopInboxListener = onSnapshot(inboxQuery, snapshot => {
    currentConversations = snapshot.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => !c.deleted).sort((a,b) => tsMillis(b.updatedAt || b.lastMessageAt) - tsMillis(a.updatedAt || a.lastMessageAt));
    try { sessionStorage.setItem(inboxCacheKey(), JSON.stringify({ savedAt: Date.now(), conversations: currentConversations })); } catch {}
    renderConversationList(currentConversations);
    if (currentRouteName() === "notifications") renderNotificationCenter();
    const notificationBaselineKey=`hv-inbox-baseline-${currentUser.uid}`;
    if(localStorage.getItem(notificationBaselineKey)==="1") notifyIncomingActivity(currentConversations);
    else { currentConversations.forEach(c=>{const stamp=tsMillis(c.lastMessageAt);if(stamp)localStorage.setItem(`hv-notified-${currentUser.uid}-${c.id}`,String(stamp));});localStorage.setItem(notificationBaselineKey,"1"); }
    if (activeConversationId) {
      const latest = currentConversations.find(x => x.id === activeConversationId);
      if (latest) { activeConversation = latest; renderChatHeading(); }
    }
  }, error => { console.error("Inbox listener", error); $("#conversationList").innerHTML = '<div class="empty-note">Could not load conversations. Check Supabase database rules.</div>'; });
}
function conversationLabel(conversation) {
  if (conversation.isGroup) return conversation.groupName || "Team conversation";
  const names = conversation.participantNames || {};
  const otherUid = (conversation.participants || []).find(uid => uid !== currentUser?.uid);
  return names[otherUid] || "Direct message";
}
function getChatPreferences() {
  try { return JSON.parse(localStorage.getItem(`hv-chat-settings-${currentUser?.uid || "guest"}`) || "{}"); }
  catch { return {}; }
}
function setChatPreference(key, value) {
  const prefs = getChatPreferences(); prefs[key] = value;
  localStorage.setItem(`hv-chat-settings-${currentUser?.uid || "guest"}`, JSON.stringify(prefs));
}
function chatIsUnread(c) {
  if (!currentUser || c.lastMessageSender === currentUser.uid) return false;
  return tsMillis(c.lastMessageAt) > tsMillis(c.readAtBy?.[currentUser.uid]);
}
function renderConversationList(rows) {
  const term = $("#conversationSearch")?.value.trim().toLowerCase() || "";
  const prefs = getChatPreferences(); const archived = new Set(prefs.archived || []); const pinned = new Set(prefs.pinned || []);
  let visible = rows.filter(c => { const hiddenAt=tsMillis(c.hiddenForBy?.[currentUser?.uid]); return !hiddenAt || tsMillis(c.lastMessageAt)>hiddenAt; }).filter(c => `${conversationLabel(c)} ${c.lastMessage || ""} ${(c.participantNames ? Object.values(c.participantNames) : []).join(" ")}`.toLowerCase().includes(term));
  visible = visible.filter(c => {
    if (activeChatFilter === "archived") return archived.has(c.id);
    if (archived.has(c.id)) return false;
    if (activeChatFilter === "unread") return chatIsUnread(c);
    if (activeChatFilter === "groups") return c.isGroup;
    return true;
  });
  visible.sort((a,b) => Number(pinned.has(b.id))-Number(pinned.has(a.id)) || tsMillis(b.updatedAt || b.lastMessageAt) - tsMillis(a.updatedAt || a.lastMessageAt));
  $("#conversationCount").textContent = String(visible.length);
  const list = $("#conversationList");
  if (!visible.length) { list.innerHTML = `<div class="empty-note">${term ? "No chats match that search." : activeChatFilter === "archived" ? "No archived chats." : "No conversations yet. Find a builder and send the first message."}</div>`; return; }
  list.innerHTML = visible.map(c => {
    const unread = chatIsUnread(c); const otherUid = (c.participants || []).find(uid => uid !== currentUser?.uid);
    const avatar = c.isGroup ? "✦" : initials(c.participantNames?.[otherUid] || conversationLabel(c));
    const time = tsMillis(c.lastMessageAt) ? new Date(tsMillis(c.lastMessageAt)).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "";
    const preview = c.lastMessageSender === currentUser?.uid ? `You: ${c.lastMessage || ""}` : (c.lastMessage || (c.isGroup ? "Group created" : "Say hello"));
    return `<button class="conversation-item ${c.id === activeConversationId ? "selected" : ""} ${unread ? "has-unread" : ""}" data-conversation="${esc(c.id)}"><span class="conversation-avatar ${c.isGroup ? "group-avatar" : ""}">${esc(avatar)}</span><span class="conversation-copy"><b>${esc(conversationLabel(c))}</b><small>${esc(preview)}</small></span><span class="conversation-side-meta"><time>${esc(time)}</time>${unread ? '<i class="unread-dot"></i>' : (pinned.has(c.id) ? '<i class="pinned-mark">⌖</i>' : '')}</span></button>`;
  }).join("");
  list.querySelectorAll("[data-conversation]").forEach(b => b.onclick = () => { chatReturnRoute = null; selectConversation(visible.find(c => c.id === b.dataset.conversation)); });
}
async function hideChatForMe() {
  if(!activeConversationId||!requireAccount())return;
  try{await updateDoc(doc(db,"conversations",activeConversationId),{[`hiddenForBy.${currentUser.uid}`]:serverTimestamp()});toast("Chat deleted from your chat list. It will reappear if a new message arrives.");activeConversation=null;activeConversationId=null;if(stopMessageListener)stopMessageListener();stopMessageListener=null;$("#chatActive").hidden=true;$("#chatPlaceholder").hidden=false;renderConversationList(currentConversations);}catch(error){toast(friendlyError(error));}
}
async function clearChatForMe() {
  if(!activeConversationId||!requireAccount())return;
  if(!(await confirmInApp("Clear all messages from your view? Other members will still see their copies.","Clear chat")))return;
  try{await updateDoc(doc(db,"conversations",activeConversationId),{[`clearAtBy.${currentUser.uid}`]:serverTimestamp()});activeConversation={...activeConversation,clearAtBy:{...(activeConversation.clearAtBy||{}),[currentUser.uid]:Date.now()}};renderMessages(currentMessages);toast("Chat cleared from your view.");}catch(error){toast(friendlyError(error));}
}
async function openChatActions(){
  if(!activeConversation){toast("Choose a chat first.");return;}
  const prefs=getChatPreferences(),pinned=new Set(prefs.pinned||[]),archived=new Set(prefs.archived||[]);
  const c=activeConversation;
  const choice=await chooseInApp("Chat options",`Manage ${conversationLabel(c)}. Deleting a chat only removes it from your own list.`,[
    {value:"pin",label:pinned.has(c.id)?"Unpin chat":"Pin chat",variant:"outline"},
    {value:"archive",label:archived.has(c.id)?"Unarchive chat":"Archive chat",variant:"outline"},
    {value:"clear",label:"Clear chat for me",variant:"outline"},
    {value:"delete",label:"Delete chat for me",variant:"danger"},
    {value:"cancel",label:"Close",variant:"outline"}
  ]);
  if(!choice||choice==="cancel")return;
  if(choice==="clear"){await clearChatForMe();return;} if(choice==="delete"){if(await confirmInApp("Remove this conversation from your chat list? The other participants keep their chat and messages.","Delete chat for me"))await hideChatForMe();return;}
  const list=choice==="pin"?"pinned":"archived";const ids=new Set(prefs[list]||[]);ids.has(c.id)?ids.delete(c.id):ids.add(c.id);prefs[list]=[...ids];localStorage.setItem(`hv-chat-settings-${currentUser?.uid||"guest"}`,JSON.stringify(prefs));renderConversationList(currentConversations);toast(choice==="pin"?"Pin preference updated.":"Archive preference updated.");
}

function renderChatHeading() {
  if (!activeConversation) return;
  $("#chatTitle").textContent = conversationLabel(activeConversation);
  const avatarEl=$("#chatContactAvatar");
  if(avatarEl){const imageUrl=activeConversation.isGroup?validUrl(activeConversation.groupPhotoUrl):"";avatarEl.innerHTML=imageUrl?`<img src="${esc(imageUrl)}" alt="" loading="lazy">`:esc(activeConversation.isGroup?"✦":initials(conversationLabel(activeConversation)));if(!activeConversation.isGroup){const other=(activeConversation.participants||[]).find(uid=>uid!==currentUser?.uid);if(other)getDoc(doc(db,"publicProfiles",other)).then(snap=>{const photo=snap.exists()?profileAvatarUrl(snap.data()):"";if(activeConversationId===activeConversation.id&&photo){avatarEl.innerHTML=`<img src="${esc(photo)}" alt="" loading="lazy">`;}else if(activeConversationId===activeConversation.id&&!photo){avatarEl.textContent=initials(conversationLabel(activeConversation));}}).catch(()=>{});}}

  const members = (activeConversation.participants || []).length;
  $("#chatSubtitle").textContent = activeConversation.isGroup ? `${members} members · ${activeConversation.groupName || "Team chat"}` : "Direct conversation · click to view profile";
  const canManage = Boolean(activeConversation.isGroup && (activeConversation.createdBy === currentUser?.uid || (activeConversation.admins || []).includes(currentUser?.uid)));
  // Every group participant can open the roster and member profiles; management controls remain role-gated inside the dialog.
  $("#groupManageBtn").hidden = !activeConversation.isGroup;
}
function selectConversation(conversation) {
  if (!conversation || !currentUser) return;
  if (activeConversationId && activeConversationId !== conversation.id && pendingChatFile) {
    pendingChatFile = null;
    renderPendingChatAttachment();
  }
  activeConversation = conversation; activeConversationId = conversation.id; replyingToMessageId = null; currentMessages = [];
  let restoredMessages = false;
  try {
    const cached = JSON.parse(sessionStorage.getItem(messagesCacheKey(conversation.id)) || "null");
    if (cached?.savedAt && Date.now() - cached.savedAt < 24 * 60 * 60 * 1000 && Array.isArray(cached.messages)) {
      currentMessages = cached.messages;
      restoredMessages = true;
    }
  } catch {}
  $("#messageList").innerHTML = restoredMessages ? "" : '<div class="loading-card">Loading conversation…</div>';
  if (restoredMessages) renderMessages(currentMessages, { forceBottom: true });
  $("#chatPlaceholder").hidden = true; $("#chatActive").hidden = false; $(".chat-workspace")?.classList.add("has-active-chat"); renderChatHeading(); updateReplyPreview();
  if (restoredMessages && currentMessages.some(message => message.attachment?.storagePath)) void hydrateChatAttachmentUrls(conversation.id, currentMessages);
  if (stopMessageListener) stopMessageListener(); if (stopTypingListener) stopTypingListener();
  lastTypingPublishedAt = 0;
  const conversationId = conversation.id;
  const messagesQuery = query(collection(db, "conversations", conversation.id, "messages"), orderBy("createdAt", "desc"), limit(120));
  let firstMessagesSnapshot = true, pendingSnapshot = null, renderFrame = 0, lastReceiptMessageId = "";
  stopMessageListener = onSnapshot(messagesQuery, snapshot => {
    pendingSnapshot = snapshot;
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      if (activeConversationId !== conversationId || !pendingSnapshot) return;
      const currentSnapshot = pendingSnapshot; pendingSnapshot = null;
      const previousById = new Map(currentMessages.map(message => [message.id, message]));
      const nextMessages = currentSnapshot.docs.map(d => {
        const next = { id: d.id, ...d.data() };
        const previous = previousById.get(next.id);
        // Firestore snapshots contain the stored path, not the signed URL. Keep an
        // already-hydrated URL when a reaction/edit/read receipt causes a new snapshot.
        if (next.attachment?.storagePath && !next.attachment.url && previous?.attachment?.url) {
          next.attachment = { ...next.attachment, url: previous.attachment.url };
        }
        return next;
      }).reverse();
      const oldIds = new Set(previousById.keys());
      const arrivingIds = new Set(firstMessagesSnapshot ? [] : nextMessages.filter(message => !oldIds.has(message.id)).map(message => message.id));
      const addedAttachments = nextMessages.filter(message => message.attachment?.storagePath && !message.attachment?.url);
      currentMessages = nextMessages;
      cacheConversationMessages(conversationId);
      renderMessages(currentMessages, { animateIds: arrivingIds, forceBottom: firstMessagesSnapshot });
      firstMessagesSnapshot = false;
      if (addedAttachments.length) hydrateChatAttachmentUrls(conversationId, nextMessages).catch(error => console.warn("Chat attachment preview unavailable", error));
      const latestIncoming = [...nextMessages].reverse().find(message => message.authorUid !== currentUser?.uid);
      if (latestIncoming && latestIncoming.id !== lastReceiptMessageId) {
        lastReceiptMessageId = latestIncoming.id;
        markConversationDelivered(conversationId).catch(()=>{});
        markConversationRead(conversationId).catch(()=>{});
      }
    });
  }, error => { console.error("Messages listener", error); $("#messageList").innerHTML = '<div class="empty-note">Could not load messages. Check Supabase database rules.</div>'; });
  startTypingListener(conversation.id);
  renderConversationListFromSnapshotSelection();
}
function renderConversationListFromSnapshotSelection() { $$(".conversation-item").forEach(b => b.classList.toggle("selected", b.dataset.conversation === activeConversationId)); }
function updateReplyPreview() {
  const preview = $("#replyPreview"); if (!preview) return;
  const message = currentMessages.find(m => m.id === replyingToMessageId);
  preview.hidden = !message;
  if (message) { $("#replyAuthor").textContent = message.authorUid === currentUser?.uid ? "yourself" : (message.authorName || "member"); $("#replyText").textContent = message.deleted ? "Deleted message" : (message.text || message.attachment?.name || "Attachment"); }
}
function chatDayLabel(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date(); today.setHours(0,0,0,0);
  const target = new Date(date); target.setHours(0,0,0,0);
  const days = Math.round((today - target) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
}
function renderMessages(messages, options = {}) {
  const animateIds = options.animateIds instanceof Set ? options.animateIds : new Set();
  const term = $("#messageSearch")?.value.trim().toLowerCase() || "";
  const clearAt=tsMillis(activeConversation?.clearAtBy?.[currentUser?.uid]);
  const visible = messages.filter(m => !m.hiddenForBy?.[currentUser?.uid] && (!clearAt || tsMillis(m.createdAt)>clearAt)).filter(m => !term || String(m.text || "").toLowerCase().includes(term) || String(m.authorName || "").toLowerCase().includes(term) || String(m.attachment?.name || "").toLowerCase().includes(term));
  const box = $("#messageList"); if (!box) return;
  const wasNearBottom = options.forceBottom || (box.scrollHeight - box.scrollTop - box.clientHeight < 140);
  if ($("#messageSearchCount")) $("#messageSearchCount").textContent = term ? `${visible.length} matches` : `${messages.length} messages`;
  if (!visible.length) { box.innerHTML = `<div class="empty-note message-empty">${term ? "No messages match your search." : "This is the beginning of this chat. Say hello 👋"}</div>`; return; }
  const prefs = getChatPreferences(); const starred = new Set(prefs.starred || []);
  let previousDay = "";
  box.innerHTML = visible.map(m => {
    const mine = m.authorUid === currentUser?.uid; const created = tsMillis(m.createdAt); const messageDate = created ? new Date(created) : null; const dayKey = messageDate ? `${messageDate.getFullYear()}-${messageDate.getMonth()}-${messageDate.getDate()}` : "";
    const separator = dayKey && dayKey !== previousDay ? `<div class="message-date-separator"><span>${esc(chatDayLabel(created))}</span></div>` : "";
    previousDay = dayKey || previousDay;
    const time = created ? messageDate.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "Sending…";
    const fullTime = created ? messageDate.toLocaleString() : "Message is being sent";
    const canEdit = mine && !m.deleted && created && Date.now() - created <= 15*60*1000;
    const reply = m.replyTo ? `<div class="message-reply-quote"><b>${esc(m.replyTo.authorName || "Reply")}</b><span>${esc(m.replyTo.text || "Original message")}</span></div>` : "";
    let attachment = "";
    if (m.attachment?.url && !m.deleted) {
      const url = validUrl(m.attachment.url); const type = String(m.attachment.type || "");
      if (type.startsWith("image/")) attachment = `<a class="chat-attachment-image" href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="${esc(m.attachment.name || "Shared image")}" loading="lazy"></a>`;
      else if (type.startsWith("audio/")) attachment = `<audio class="chat-audio" controls preload="none" src="${esc(url)}"></audio>`;
      else if (type.startsWith("video/")) attachment = `<video class="chat-video" controls preload="metadata" src="${esc(url)}"></video>`;
      else attachment = `<a class="chat-file-card" href="${esc(url)}" target="_blank" rel="noopener"><span>↧</span><span><b>${esc(m.attachment.name || "Shared file")}</b><small>${esc(formatFileSize(m.attachment.size || 0))}</small></span></a>`;
    }
    const reactions = Object.entries(m.reactions || {}).reduce((acc,[uid,emoji]) => { if (emoji) acc[emoji]=(acc[emoji]||0)+1; return acc; }, {});
    const pinnedMessages = new Set(prefs.pinnedMessages || []);
    const isPinnedHere = pinnedMessages.has(`${activeConversationId}:${m.id}`);
    const reactionHtml = Object.entries(reactions).map(([emoji,count])=>`<button class="reaction-chip ${(m.reactions||{})[currentUser?.uid]===emoji?"mine":""}" type="button" data-react-message="${esc(m.id)}" data-emoji="${esc(emoji)}">${esc(emoji)} <span>${count}</span></button>`).join("");
    const readAt = activeConversation?.readAtBy || {}; const deliveredAt=activeConversation?.deliveredAtBy||{}; const recipients = (activeConversation?.participants || []).filter(uid=>uid!==currentUser?.uid);
    const readByAll = recipients.length && recipients.every(uid=>tsMillis(readAt[uid])>=created && created>0);
    const deliveredByAll = recipients.length && recipients.every(uid=>tsMillis(deliveredAt[uid])>=created && created>0);
    const deliveryLabel=readByAll?"Read":deliveredByAll?"Delivered":"Sent";
    const status = mine ? `<span class="message-ticks ${readByAll?"read":deliveredByAll?"delivered":""}" title="${deliveryLabel}">${readByAll?"✓✓":deliveredByAll?"✓✓":"✓"}</span>` : "";
    const messageText = m.sharedItem ? "" : (m.deleted ? '<span class="deleted-message">This message was deleted.</span>' : esc(m.text || ""));
    const shared = m.sharedItem ? `<div class="chat-shared-card"><span class="chat-shared-kicker">${esc(m.sharedItem.type || "Shared item")} · HACKTHETA BY KYZEPT.AI</span><b>${esc(m.sharedItem.title || "Shared update")}</b><small>${esc(m.sharedItem.description || "Open this shared item.")}</small>${Array.isArray(m.sharedItem.details) && m.sharedItem.details.length ? `<span class="chat-shared-details">${m.sharedItem.details.slice(0,4).map(row => `<i><b>${esc(row.label || "")}</b> ${esc(row.value || "")}</i>`).join("")}</span>` : ""}<span class="chat-shared-links"><a href="${esc(validUrl(m.sharedItem.url) || "/")}" target="_blank" rel="noopener noreferrer">Official website ↗</a><a href="${esc(validUrl(m.sharedItem.hackthetaUrl) || `${location.origin}/opportunities`)}" target="_blank" rel="noopener noreferrer">Open on HackTheta ↗</a></span></div>` : "";
    const forwarded = m.forwarded ? '<small class="message-forwarded">↪ Forwarded</small>' : "";
    return `${separator}<article class="message-row ${mine ? "mine" : "theirs"} ${animateIds.has(m.id) ? "is-new" : ""}" data-message-row="${esc(m.id)}"><div class="message-bubble">${!mine?`<button type="button" class="message-author-button" data-view-message-author="${esc(m.authorUid || "")}">${esc(m.authorName || "Teammate")} <span>↗</span></button>`:""}${forwarded}${reply}${shared}${attachment}${messageText?`<p>${messageText}</p>`:""}<div class="message-meta"><time datetime="${messageDate ? messageDate.toISOString() : ""}" title="${esc(fullTime)}">${esc(time)}${m.edited ? " · edited" : ""}</time>${status}</div>${reactionHtml}${isPinnedHere?'<small class="message-pinned-label">⌖ Pinned on this device</small>':""}<div class="message-hover-actions"><button type="button" data-reply-message="${esc(m.id)}" title="Reply">↩</button><button type="button" data-pin-message="${esc(m.id)}" title="Pin on this device">${isPinnedHere?"⌖":"♧"}</button><button type="button" data-react-message="${esc(m.id)}" data-emoji="👍" title="React">☺</button><button type="button" data-copy-message="${esc(m.id)}" title="Copy">▢</button><button type="button" data-star-message="${esc(m.id)}" title="Star">${starred.has(`${activeConversationId}:${m.id}`)?"★":"☆"}</button>${mine&&canEdit?`<button type="button" data-edit-message="${esc(m.id)}" title="Edit">✎</button>`:""}${!mine?`<button type="button" data-report-message="${esc(m.id)}" title="Report message">⚑</button>`:""}<button type="button" data-delete-message="${esc(m.id)}" title="Delete for me or everyone">⌫</button><button type="button" data-forward-message="${esc(m.id)}" title="Forward">↗</button></div></div></article>`;
  }).join("");
  box.querySelectorAll("[data-view-message-author]").forEach(b => b.onclick = () => { if (b.dataset.viewMessageAuthor) viewMember(b.dataset.viewMessageAuthor); });
  box.querySelectorAll("[data-edit-message]").forEach(b => b.onclick = () => editMessage(b.dataset.editMessage));
  box.querySelectorAll("[data-delete-message]").forEach(b => b.onclick = () => deleteMessage(b.dataset.deleteMessage));
  box.querySelectorAll("[data-reply-message]").forEach(b => b.onclick = () => setReply(b.dataset.replyMessage));
  box.querySelectorAll("[data-react-message]").forEach(b => b.onclick = () => toggleMessageReaction(b.dataset.reactMessage,b.dataset.emoji || "👍"));
  box.querySelectorAll("[data-copy-message]").forEach(b => b.onclick = () => copyMessage(b.dataset.copyMessage));
  box.querySelectorAll("[data-star-message]").forEach(b => b.onclick = () => toggleStarMessage(b.dataset.starMessage));
  box.querySelectorAll("[data-pin-message]").forEach(b => b.onclick = () => togglePinMessage(b.dataset.pinMessage));
  box.querySelectorAll("[data-report-message]").forEach(b => b.onclick = () => reportMessage(b.dataset.reportMessage));
  box.querySelectorAll("[data-forward-message]").forEach(b => b.onclick = () => forwardMessage(b.dataset.forwardMessage));
  if (wasNearBottom) box.scrollTop = box.scrollHeight;
}
function formatFileSize(bytes) { if (!bytes) return "File"; const units=["B","KB","MB","GB"]; let value=bytes,index=0; while(value>=1024&&index<units.length-1){value/=1024;index++;} return `${value.toFixed(index?1:0)} ${units[index]}`; }
function setReply(messageId) { const message=currentMessages.find(m=>m.id===messageId); if(!message)return; replyingToMessageId=messageId; updateReplyPreview(); $("#messageText").focus(); }
async function toggleMessageReaction(messageId, emoji) {
  if (!requireAccount() || !activeConversationId) return;
  const message=currentMessages.find(m=>m.id===messageId); if(!message)return;
  const reactions={...(message.reactions||{})}; if(reactions[currentUser.uid]===emoji) delete reactions[currentUser.uid]; else reactions[currentUser.uid]=emoji;
  try { await updateDoc(doc(db,"conversations",activeConversationId,"messages",messageId),{reactions}); }
  catch(error){toast(friendlyError(error));}
}
async function copyMessage(messageId) { const m=currentMessages.find(x=>x.id===messageId); if(!m)return; try{await navigator.clipboard.writeText(m.text||m.attachment?.url||"");toast("Message copied.");}catch{toast("Clipboard access was blocked by your browser.");} }
function toggleStarMessage(messageId) { const prefs=getChatPreferences();const starred=new Set(prefs.starred||[]);const key=`${activeConversationId}:${messageId}`;starred.has(key)?starred.delete(key):starred.add(key);setChatPreference("starred",[...starred]);renderMessages(currentMessages);toast(starred.has(key)?"Message saved to starred items.":"Removed from starred items."); }
function togglePinMessage(messageId) {
  const prefs=getChatPreferences();const key=`${activeConversationId}:${messageId}`;const pins=new Set(prefs.pinnedMessages||[]);pins.has(key)?pins.delete(key):pins.add(key);setChatPreference("pinnedMessages",[...pins]);renderMessages(currentMessages);toast(pins.has(key)?"Message pinned on this device.":"Message unpinned on this device.");
}
async function reportMessage(messageId) {
  if(!requireAccount())return;
  const message=currentMessages.find(item=>item.id===messageId);
  if(!message||message.authorUid===currentUser.uid)return;
  const details=await promptInApp("Report this message",`Explain what is wrong with this message from ${message.authorName||"this member"}. Reports are reviewed by authorised moderators.`,"","Report reason");
  if(details===null||!details.trim())return;
  try{
    await addDoc(collection(db,"reports"),{createdBy:currentUser.uid,targetUid:message.authorUid,targetName:message.authorName||"Member",category:"message",details:`Conversation ${activeConversationId}; message ${messageId}. ${details.trim()}`.slice(0,1000),status:"new",createdAt:serverTimestamp()});
    toast("Message report submitted.");
  }catch(error){toast(friendlyError(error));}
}
async function forwardMessage(messageId) {
  const m=currentMessages.find(x=>x.id===messageId); if(!m)return;
  const choices=currentConversations.filter(c=>c.id!==activeConversationId).slice(0,20);
  if(!choices.length){toast("Open another conversation before forwarding.");return;}
  if(m.sharedItem){
    const listing=choices.map((c,i)=>`${i+1}. ${conversationLabel(c)}`).join("\n");
    const entered=await promptInApp("Forward shared item", `Choose the destination number:\n${listing}`, "1", "Destination number");
    if(entered===null)return;const target=choices[Number(entered)-1]; if(!target){toast("Choose a valid conversation number.");return;}
    try{await sendSharedItemToConversation(m.sharedItem,target.id,true);toast("Shared item forwarded.");}catch(error){toast(friendlyError(error));}
    return;
  }
  if(m.attachment){toast("For privacy, download the attachment and upload it again in the destination chat. Only text messages can be forwarded directly.");return;}
  const listing=choices.map((c,i)=>`${i+1}. ${conversationLabel(c)}`).join("\n");
  const entered=await promptInApp("Forward message", `Choose the destination number:\n${listing}`, "1", "Destination number");
  if(entered===null)return;const choice=Number(entered);const target=choices[choice-1]; if(!target){toast("Choose a valid conversation number.");return;}
  try{await addDoc(collection(db,"conversations",target.id,"messages"),{authorUid:currentUser.uid,authorName:publicProfile?.displayName||currentUser.displayName||"Member",text:m.text||"",kind:"text",createdAt:serverTimestamp(),forwarded:true});await updateDoc(doc(db,"conversations",target.id),{lastMessage:(m.text||"").slice(0,180),lastMessageSender:currentUser.uid,lastMessageAt:serverTimestamp(),updatedAt:serverTimestamp()});toast("Message forwarded.");}
  catch(error){toast(friendlyError(error));}
}
async function markConversationDelivered(conversationId) {if(!currentUser||!db||!conversationId)return;try{await updateDoc(doc(db,"conversations",conversationId),{[`deliveredAtBy.${currentUser.uid}`]:serverTimestamp()});}catch(error){console.warn("Delivery receipt update was blocked",error);}}
async function markConversationRead(conversationId) { if(!currentUser||!db||!conversationId)return; try{await updateDoc(doc(db,"conversations",conversationId),{[`readAtBy.${currentUser.uid}`]:serverTimestamp()});}catch(error){console.warn("Read receipt update was blocked",error);} }
function startTypingListener(conversationId) {
  if(stopTypingListener)stopTypingListener();
  stopTypingListener=onSnapshot(collection(db,"conversations",conversationId,"typing"),snapshot=>{
    const active=snapshot.docs.map(d=>d.data()).filter(d=>d.uid!==currentUser?.uid&&Date.now()-tsMillis(d.updatedAt)<7000);
    const indicator=$("#typingIndicator"); if(indicator){indicator.hidden=!active.length;indicator.textContent=active.length===1?`${active[0].displayName||"Someone"} is typing…`:`${active.length} people are typing…`;}
  },()=>{});
}
let lastTypingPublishedAt = 0;
async function publishTyping() {
  if(!currentUser||!activeConversationId||!db)return;
  const now = Date.now();
  if (now - lastTypingPublishedAt < 1400) return;
  lastTypingPublishedAt = now;
  const conversationId = activeConversationId;
  try{await setDoc(doc(db,"conversations",conversationId,"typing",currentUser.uid),{uid:currentUser.uid,displayName:publicProfile?.displayName||currentUser.displayName||"Member",updatedAt:serverTimestamp()});}catch{}
  clearTimeout(typingStopTimer); typingStopTimer=setTimeout(()=>{if(activeConversationId===conversationId&&currentUser)deleteDoc(doc(db,"conversations",conversationId,"typing",currentUser.uid)).catch(()=>{});},4500);
}
async function chatMediaRequest(payload) {
  if (!currentUser) throw new Error("Sign in to share chat media.");
  const idToken = await currentUser.getIdToken();
  const response = await fetch("/api/chat-media", { method:"POST", headers:{"Content-Type":"application/json","Authorization":`Bearer ${idToken}`}, body:JSON.stringify(payload) });
  const data = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(data.error || `Media service returned ${response.status}.`);
  return data;
}
async function uploadChatFile(file, kindOverride="file", conversationId=activeConversationId) {
  if (!supabaseClient) throw new Error("Chat media storage is not configured yet. Complete the Supabase setup in docs/AGENT37_AI_SETUP.md.");
  if (!conversationId || !currentUser) throw new Error("Choose a conversation before uploading.");
  const allowed = file.type.startsWith("image/") || file.type.startsWith("video/") || file.type.startsWith("audio/") || ["application/pdf","text/plain","application/zip","application/msword","application/vnd.ms-excel","application/vnd.ms-powerpoint","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.presentationml.presentation","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(file.type);
  if (!allowed) throw new Error("That file type is not supported.");
  if (file.size > 15 * 1024 * 1024) throw new Error("Attachments must be 15 MB or smaller.");
  const data = await chatMediaRequest({action:"create-upload",conversationId,fileName:file.name,contentType:file.type,size:file.size});
  const { error } = await supabaseClient.storage.from(supabaseConfig.bucket || "chat-media").uploadToSignedUrl(data.path,data.token,file,{contentType:file.type,upsert:false});
  if (error) throw new Error(error.message || "Supabase upload failed.");
  return {name:String(file.name||`${kindOverride}.bin`).slice(0,120),type:file.type,size:file.size,storagePath:data.path};
}
async function hydrateChatAttachmentUrls(conversationId, messages) {
  if (!supabaseClient || !currentUser) return;
  const paths=[...new Set(messages.map(m=>m.attachment?.storagePath).filter(Boolean))].slice(-40);
  if (!paths.length) return;
  try {
    const data=await chatMediaRequest({action:"create-downloads",conversationId,paths});
    if (activeConversationId!==conversationId) return;
    const byPath=new Map((data.urls||[]).map(item=>[item.path,item.signedUrl]));
    // Apply URLs to the latest live message state, not the possibly stale array
    // captured before the network request. Preserve URLs outside the 40-path batch.
    const latestMessages = activeConversationId === conversationId ? currentMessages : messages;
    currentMessages=latestMessages.map(m=>{
      const path=m.attachment?.storagePath, signedUrl=path ? byPath.get(path) : "";
      return signedUrl ? {...m,attachment:{...m.attachment,url:signedUrl}} : m;
    });
    renderMessages(currentMessages);
  } catch(error) { console.warn("Could not sign private media URLs",error); }
}
async function sendMessage(event) {
  event.preventDefault();
  if (!requireAccount()) return;
  if (!activeConversationId) { toast("Choose a conversation first."); return; }
  const text = $("#messageText").value.trim();
  if (!text && !pendingChatFile) return;
  if (text.length > 2000) { toast("Messages must be 2,000 characters or fewer."); return; }
  const file = pendingChatFile;
  const kind = file ? (file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : "file") : "text";
  await submitChatMessage({ text, kind, ...(file ? { file } : {}) });
}
async function submitChatMessage(payload) {
  if (isSendingChatMessage) return false;
  if (!requireAccount() || !activeConversationId) { toast("Choose a conversation first."); return false; }

  const conversationId = activeConversationId;
  const messageText = String(payload.text || "").trim().slice(0, 2000);
  if (!messageText && !payload.attachment && !payload.file) return false;
  const sendButton = $("#messageForm button");
  const input = $("#messageText");
  const draftAtSend = input?.value ?? "";
  const previousLabel = sendButton?.textContent || "➤";
  const reply = replyingToMessageId ? currentMessages.find(m => m.id === replyingToMessageId) : null;
  const replyTo = reply ? {
    messageId: reply.id,
    authorName: reply.authorName || "Member",
    text: (reply.text || reply.attachment?.name || "Attachment").slice(0, 160)
  } : null;
  const conversationRef = doc(db, "conversations", conversationId);
  const body = {
    authorUid: currentUser.uid,
    authorName: publicProfile?.displayName || currentUser.displayName || "Member",
    text: messageText,
    kind: payload.kind || "text",
    createdAt: serverTimestamp(),
    ...(replyTo ? { replyTo } : {}),
    ...(payload.attachment ? { attachment: payload.attachment } : {})
  };

  isSendingChatMessage = true;
  if (sendButton) {
    sendButton.disabled = true;
    sendButton.setAttribute("aria-busy", "true");
    sendButton.textContent = "…";
  }
  if (input) input.disabled = true;

  let saved = false;
  try {
    if (payload.file) {
      if (sendButton) sendButton.textContent = "Uploading…";
      const attachment = await uploadChatFile(payload.file, "file", conversationId);
      body.attachment = attachment;
    }
    // The nested collection path is conversations/{id}/messages. The data-layer
    // now preserves the parent document path for this Firestore-style call.
    if (sendButton && payload.file) sendButton.textContent = "Sending…";
    const savedMessageRef = await addDoc(collection(conversationRef, "messages"), body);
    saved = true;
    // Show the confirmed write immediately. The realtime/polling listener will
    // reconcile this optimistic row with the canonical database snapshot.
    if (activeConversationId === conversationId && savedMessageRef?.id) {
      currentMessages = [...currentMessages, { ...body, id: savedMessageRef.id, createdAt: Date.now() }];
      cacheConversationMessages(conversationId);
      renderMessages(currentMessages);
      const messageList = $("#messageList");
      if (messageList) messageList.scrollTop = messageList.scrollHeight;
    }

    // A message is already safely stored at this point. A preview update failure
    // must not invite a retry that would create a duplicate message.
    void updateDoc(conversationRef, {
      lastMessage: (messageText || body.attachment?.name || "Attachment").slice(0, 180),
      lastMessageSender: currentUser.uid,
      lastMessageAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }).catch(metadataError => console.warn("Message sent, but conversation preview update failed", metadataError));

    if (activeConversationId === conversationId) {
      if (input && input.value === draftAtSend) input.value = "";
      if (payload.file && pendingChatFile === payload.file) {
        pendingChatFile = null;
        renderPendingChatAttachment();
      }
      replyingToMessageId = null;
      updateReplyPreview();
    }
    if (typingStopTimer) clearTimeout(typingStopTimer);
    deleteDoc(doc(db, "conversations", conversationId, "typing", currentUser.uid)).catch(() => {});
    return true;
  } catch (error) {
    console.error("Could not send chat message", error);
    toast(saved ? "Message sent, but the chat is still refreshing." : `Message not sent: ${friendlyError(error)}`);
    return saved;
  } finally {
    isSendingChatMessage = false;
    if (input) input.disabled = false;
    if (sendButton) {
      sendButton.disabled = false;
      sendButton.removeAttribute("aria-busy");
      sendButton.textContent = previousLabel;
    }
    if (activeConversationId === conversationId && input && document.activeElement === input) input.focus();
  }
}
function renderPendingChatAttachment() {
  const preview = $("#chatAttachmentPreview");
  if (!preview) return;
  const file = pendingChatFile;
  preview.hidden = !file;
  if (!file) {
    preview.replaceChildren();
    if (pendingAudioObjectUrl) URL.revokeObjectURL(pendingAudioObjectUrl);
    pendingAudioObjectUrl = ""; pendingAudioObjectFile = null;
    return;
  }
  const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  const isAudio = file.type.startsWith("audio/");
  const label = isPdf ? "PDF document" : file.type.startsWith("image/") ? "Image" : file.type.startsWith("video/") ? "Video" : isAudio ? "Voice note / audio" : "File attachment";
  if (isAudio) {
    if (pendingAudioObjectFile !== file) {
      if (pendingAudioObjectUrl) URL.revokeObjectURL(pendingAudioObjectUrl);
      pendingAudioObjectUrl = URL.createObjectURL(file);
      pendingAudioObjectFile = file;
    }
  } else if (pendingAudioObjectUrl) {
    URL.revokeObjectURL(pendingAudioObjectUrl); pendingAudioObjectUrl = ""; pendingAudioObjectFile = null;
  }
  preview.innerHTML = `<div class="chat-attachment-preview-icon" aria-hidden="true">${isPdf ? "PDF" : file.type.startsWith("image/") ? "IMG" : file.type.startsWith("video/") ? "VID" : isAudio ? "♫" : "FILE"}</div><div class="chat-attachment-preview-details"><b>${esc(file.name)}</b><span>${esc(label)} · ${esc(formatFileSize(file.size))}</span>${isAudio ? `<audio class="chat-audio-preview" controls preload="metadata" src="${esc(pendingAudioObjectUrl)}"></audio>` : ""}<small>Preview ready · Press Send when you are ready</small></div><button type="button" id="removePendingChatFile" class="chat-attachment-remove" aria-label="Remove attachment" title="Remove attachment">×</button>`;
  $("#removePendingChatFile").onclick = () => { pendingChatFile = null; $("#chatFileInput").value = ""; renderPendingChatAttachment(); };
}
function handleChatFile(file) {
  if (!file || !requireAccount() || !activeConversationId) return;
  const allowed = file.type.startsWith("image/") || file.type.startsWith("video/") || file.type.startsWith("audio/") || ["application/pdf","text/plain","application/zip","application/x-zip-compressed","application/msword","application/vnd.ms-excel","application/vnd.ms-powerpoint","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.presentationml.presentation","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(file.type);
  if (!allowed) { toast("That file type is not supported."); $("#chatFileInput").value = ""; return; }
  if (file.size > 15 * 1024 * 1024) { toast("Attachments must be 15 MB or smaller."); $("#chatFileInput").value = ""; return; }
  pendingChatFile = file;
  renderPendingChatAttachment();
  $("#chatFileInput").value = "";
  toast("Attachment added to your draft. Press Send when you are ready.");
}
async function toggleVoiceRecording() {
  if (voiceRecorder?.state === "recording") {
    voiceRecorder.stop();
    $("#voiceRecordBtn").classList.remove("recording");
    $("#voiceRecordBtn").innerHTML = "◉<span>Voice</span>";
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast("Voice recording is not supported in this browser."); return;
  }
  if (!activeConversationId || !requireAccount()) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    voiceChunks = [];
    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(type => MediaRecorder.isTypeSupported?.(type)) || "";
    voiceRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    voiceRecorder.ondataavailable = event => { if (event.data.size) voiceChunks.push(event.data); };
    voiceRecorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const blob = new Blob(voiceChunks, { type: voiceRecorder?.mimeType || "audio/webm" });
      if (!blob.size) { toast("No audio was captured. Please try again."); return; }
      const extension = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
      pendingChatFile = new File([blob], `voice-note-${Date.now()}.${extension}`, { type: blob.type || "audio/webm" });
      $("#chatFileInput").value = "";
      renderPendingChatAttachment();
      toast("Voice note recorded. Listen to the preview, then press Send.");
      voiceChunks = [];
      voiceRecorder = null;
    };
    voiceRecorder.start();
    $("#voiceRecordBtn").classList.add("recording");
    $("#voiceRecordBtn").innerHTML = "■<span>Stop</span>";
    toast("Recording voice note… Press Stop when finished.");
  } catch (error) { toast(`Microphone access unavailable: ${error.message}`); }
}
async function editMessage(messageId) {
  const message = currentMessages.find(m => m.id === messageId); if (!message || message.authorUid !== currentUser?.uid) return;
  const created = tsMillis(message.createdAt); if (!created || Date.now()-created > 15*60*1000) { toast("Messages can only be edited within 15 minutes."); return; }
  const text = await promptInApp("Edit message", "Update your message. You can edit it for 15 minutes after sending.", message.text || "", "Message text"); if (text === null) return;
  const next = text.trim(); if (!next || next.length > 2000) { toast("Message must contain 1–2,000 characters."); return; }
  try { await updateDoc(doc(db,"conversations",activeConversationId,"messages",messageId), { text: next, edited: true, editedAt: serverTimestamp() }); toast("Message updated."); }
  catch (error) { toast(friendlyError(error)); }
}
async function deleteMessage(messageId) {
  const message = currentMessages.find(m => m.id === messageId); if (!message || !currentUser) return;
  const isGroupAdmin = Boolean(activeConversation?.isGroup && (activeConversation.createdBy === currentUser.uid || (activeConversation.admins || []).includes(currentUser.uid)));
  const canDeleteForEveryone = (message.authorUid === currentUser.uid || isGroupAdmin) && tsMillis(message.createdAt) && Date.now()-tsMillis(message.createdAt) <= 60*60*1000;
  const choices=[{value:"cancel",label:"Cancel",variant:"outline"},{value:"me",label:"Delete for me",variant:"outline"}];
  if(canDeleteForEveryone)choices.push({value:"everyone",label:"Delete for everyone",variant:"danger"});
  const choice=await chooseInApp("Delete message",canDeleteForEveryone?"Choose whether to remove this message only from your view or for all chat members. Delete for everyone is available for one hour after sending.":"You can remove this message from your view. Only the author or an authorised group admin can delete it for everyone.",choices);
  if(choice==="cancel"||!choice)return;
  try {
    const ref=doc(db,"conversations",activeConversationId,"messages",messageId);
    if(choice==="me"){await updateDoc(ref,{[`hiddenForBy.${currentUser.uid}`]:true});toast("Message removed from your view.");}
    else {await updateDoc(ref,{text:"This message was deleted.",deleted:true,deletedAt:serverTimestamp()});toast("Message deleted for everyone.");}
  } catch (error) { toast(friendlyError(error)); }
}

async function openChatIdentity() {
  if (!activeConversation) return;
  if (activeConversation.isGroup) { openGroupManager(); return; }
  const uid = (activeConversation.participants || []).find(x => x !== currentUser?.uid);
  if (uid) await viewMember(uid);
}
async function openGroupManager() {
  if (!activeConversation?.isGroup) return;
  const canManage = activeConversation.createdBy === currentUser?.uid || (activeConversation.admins || []).includes(currentUser?.uid);
  const participantUids = activeConversation.participants || [];
  $("#manageGroupTitle").textContent = `Group details · ${activeConversation.groupName || "team"}`;
  $("#groupInfoSummary").innerHTML = `<div class="group-info-stat"><b>${participantUids.length}</b><span>MEMBERS</span></div><div class="group-info-copy"><b>${esc(activeConversation.groupName || "Project group")}</b><small>${esc(activeConversation.groupDescription || "No group description yet.")} · Created by ${esc(activeConversation.participantNames?.[activeConversation.createdBy] || "Group owner")}</small></div><span class="group-info-badge">${canManage ? "ADMIN" : "MEMBER"}</span>`;
  $("#groupInfoEditor").hidden=!canManage;
  $("#editGroupName").value=activeConversation.groupName||""; $("#editGroupDescription").value=activeConversation.groupDescription||""; $("#editGroupPhoto").value=activeConversation.groupPhotoUrl||"";
  const rows = await Promise.all(participantUids.map(async uid => {
    try { const snap = await getDoc(doc(db,"publicProfiles",uid)); return { uid, isPublic: snap.exists(), ...(snap.exists()?snap.data():{}) }; }
    catch { return { uid, isPublic: false, displayName: activeConversation.participantNames?.[uid] || "Member" }; }
  }));
  $("#manageGroupMembers").innerHTML = rows.map(p => {
    const isOwner = p.uid === activeConversation.createdBy;
    const isAdmin = isOwner || (activeConversation.admins || []).includes(p.uid);
    const displayName = p.displayName || activeConversation.participantNames?.[p.uid] || "Member";
    const avatarUrl = p.isPublic ? profileAvatarUrl(p) : "";
    const avatar = avatarUrl ? `<img src="${esc(avatarUrl)}" alt="" loading="lazy">` : esc(initials(displayName));
    return `<article class="group-member-row"><span class="group-member-avatar">${avatar}</span><div class="group-member-main">${p.isPublic ? `<button type="button" class="group-member-profile-link" data-view-group-member="${esc(p.uid)}">${esc(displayName)} <span>↗</span></button>` : `<b>${esc(displayName)}</b>`}<small>${p.isPublic ? `@${esc(p.username || "member")} · ${esc(p.collegeShort || p.college || "College not listed")}` : "Profile private or unavailable"}</small><span class="group-member-role">${isOwner ? "Group owner" : isAdmin ? "Group admin" : "Member"}</span></div>${canManage && participantUids.length > 2 && !isOwner ? `<div class="group-member-actions">${activeConversation.createdBy === currentUser.uid ? `<button class="text-link" data-toggle-group-admin="${esc(p.uid)}">${isAdmin?"Demote":"Promote admin"}</button>` : ""}<button class="text-danger group-remove-btn" data-remove-group-member="${esc(p.uid)}">Remove</button></div>` : ""}</article>`;
  }).join("");
  $("#manageGroupMembers").querySelectorAll("[data-remove-group-member]").forEach(b => b.onclick = () => removeGroupMember(b.dataset.removeGroupMember));
  $("#manageGroupMembers").querySelectorAll("[data-toggle-group-admin]").forEach(b => b.onclick = () => toggleGroupAdmin(b.dataset.toggleGroupAdmin));
  $("#manageGroupMembers").querySelectorAll("[data-view-group-member]").forEach(b => b.onclick = () => viewMember(b.dataset.viewGroupMember));
  $("#manageGroupSearch").disabled = !canManage;
  $("#manageGroupSearchResults").innerHTML = canManage ? '<p class="muted">Search for a builder to add to this group.</p>' : '<p class="muted">Only group admins can add or remove members.</p>';
  const deleteWrap = $("#deleteGroupWrap");
  if (deleteWrap) deleteWrap.hidden = activeConversation.createdBy !== currentUser?.uid;
  showModal("manageGroupModal");
}
async function saveGroupInfo(){
  if(!activeConversation?.isGroup||!requireAccount())return;
  const c=activeConversation;const canManage=c.createdBy===currentUser.uid||(c.admins||[]).includes(currentUser.uid);if(!canManage)return;
  const groupName=$("#editGroupName").value.trim();const groupDescription=$("#editGroupDescription").value.trim();const groupPhotoUrl=validUrl($("#editGroupPhoto").value.trim());
  if(!groupName){toast("Group name is required.");return;}
  try{await updateDoc(doc(db,"conversations",c.id),{groupName:groupName.slice(0,60),groupDescription:groupDescription.slice(0,300),groupPhotoUrl,updatedAt:serverTimestamp()});activeConversation={...c,groupName,groupDescription,groupPhotoUrl};renderChatHeading();await openGroupManager();toast("Group details updated.");}catch(error){toast(friendlyError(error));}
}
async function toggleGroupAdmin(uid){
  const c=activeConversation;if(!c?.isGroup||c.createdBy!==currentUser?.uid||uid===c.createdBy)return;
  const admins=new Set(c.admins||[c.createdBy]);if(admins.has(uid))admins.delete(uid);else admins.add(uid);admins.add(c.createdBy);
  try{await updateDoc(doc(db,"conversations",c.id),{admins:[...admins],updatedAt:serverTimestamp()});activeConversation={...c,admins:[...admins]};await openGroupManager();toast(admins.has(uid)?"Group admin promoted.":"Group admin role removed.");}catch(error){toast(friendlyError(error));}
}

async function searchPublicProfiles(term, max=50) {
  const t = String(term || "").trim().toLowerCase().replace(/^@/, "");
  const base = collection(db, "publicProfiles");
  let snapshots = [];
  if (!t) {
    snapshots = [await getDocs(query(base, orderBy("updatedAt", "desc"), limit(max)))];
  } else {
    const fields = ["usernameLower", "nameLower", "collegeLower", "collegeShortLower", "courseLower", "publicEmailLower"];
    const requests = fields.map(field => getDocs(query(base, orderBy(field), startAt(t), endAt(t + "\uf8ff"), limit(30))));
    requests.push(getDocs(query(base, where("skillsLower", "array-contains", t), limit(30))));
    requests.push(getDocs(query(base, where("interestsLower", "array-contains", t), limit(30))));
    const digits = t.replace(/\D/g, "");
    if (digits.length >= 7) requests.push(getDocs(query(base, orderBy("publicPhoneDigits"), startAt(digits), endAt(digits + "\uf8ff"), limit(30))));
    snapshots = await Promise.all(requests);
  }
  const merged = new Map();
  snapshots.forEach(snapshot => snapshot.docs.forEach(d => merged.set(d.id, { uid: d.id, ...d.data() })));
  return [...merged.values()]
    .filter(p => p.uid !== currentUser?.uid)
    .filter(p => !t || [p.displayName,p.username,p.college,p.collegeShort,p.course,p.publicEmail,p.publicPhone,p.bio,...(p.skills||[]),...(p.rolesInterested||[]),...(p.interests||[])].join(" ").toLowerCase().includes(t)
      || (t.replace(/\D/g, "").length >= 7 && String(p.publicPhoneDigits || "").startsWith(t.replace(/\D/g, ""))))
    .slice(0, max);
}
async function addGroupMember(uid) {
  if (!activeConversation?.isGroup) return;
  const c = activeConversation; const canManage = c.createdBy === currentUser?.uid || (c.admins || []).includes(currentUser?.uid);
  if (!canManage) { toast("Only group admins can add members."); return; }
  try {
    const snap = await getDoc(doc(db,"publicProfiles",uid)); if (!snap.exists()) throw new Error("Profile unavailable.");
    const p = snap.data(); const participants = [...new Set([...(c.participants||[]),uid])];
    if (participants.length > 11) { toast("Groups can contain up to 11 members including you."); return; }
    const participantNames = { ...(c.participantNames||{}), [uid]: p.displayName || "Member" };
    await updateDoc(doc(db,"conversations",c.id),{participants,participantNames,updatedAt:serverTimestamp()});
    activeConversation = { ...c, participants, participantNames }; renderChatHeading(); await openGroupManager(); toast("Member added to the team.");
  } catch (error) { toast(friendlyError(error)); }
}
async function removeGroupMember(uid) {
  const c = activeConversation; if (!c?.isGroup || uid === c.createdBy) return;
  const canManage = c.createdBy === currentUser?.uid || (c.admins || []).includes(currentUser?.uid);
  if (!canManage || !(await confirmInApp("Remove this person from the group? They will lose access to future messages in this chat.","Remove group member"))) return;
  try {
    const participants = (c.participants||[]).filter(x => x !== uid); const participantNames = { ...(c.participantNames||{}) }; delete participantNames[uid];
    await updateDoc(doc(db,"conversations",c.id),{participants,participantNames,updatedAt:serverTimestamp()});
    activeConversation = { ...c, participants, participantNames }; renderChatHeading(); await openGroupManager(); toast("Member removed.");
  } catch (error) { toast(friendlyError(error)); }
}

async function reportMember(profile) {
  if (!requireAccount() || !profile?.uid) return;
  const details = await promptInApp("Report this profile",`Briefly explain why you are reporting @${profile.username || "this member"}. Keep the report factual (max 1,000 characters).`,"","Report reason");
  if (details === null || !details.trim()) return;
  try {
    await addDoc(collection(db, "reports"), {
      createdBy: currentUser.uid, targetUid: profile.uid, targetName: profile.displayName || "Member",
      category: "profile", details: details.trim().slice(0, 1000), status: "new", createdAt: serverTimestamp()
    });
    hideModal("memberModal"); toast("Report submitted. Thank you for helping keep the community safe.");
  } catch (error) { toast(friendlyError(error)); }
}

let openingDirectConversation = false;
async function startDirectConversation(profile) {
  if (!requireAccount() || openingDirectConversation) return null;
  const originRoute = currentRouteName();
  chatReturnRoute = originRoute === "messages" ? null : originRoute;
  const targetUid = profile?.uid || profile?.id;
  if (!targetUid || targetUid === currentUser.uid) { toast("You cannot start a chat with your own account."); return null; }
  openingDirectConversation = true;
  try {
    // Direct messages already use a deterministic ID in older releases. Reuse
    // it without querying every inbox row, avoiding a slow read and duplicate
    // chats while making profile-to-chat navigation deterministic.
    const participants = [currentUser.uid, targetUid].sort();
    const conversationId = `dm_${participants.map(encodeURIComponent).join("_")}`;
    const participantNames = {
      [currentUser.uid]: publicProfile?.displayName || currentUser.displayName || "Member",
      [targetUid]: profile.displayName || profile.display_name || "Member"
    };
    const conversationRef = doc(db, "conversations", conversationId);
    const existingSnapshot = await getDoc(conversationRef);
    const existingConversation = existingSnapshot.exists() ? existingSnapshot.data() : null;
    const conversation = {
      id: conversationId, isGroup: false, participants, participantNames,
      groupName: "", lastMessage: existingConversation?.lastMessage || "", updatedAt: existingConversation?.updatedAt || serverTimestamp(),
      ...(existingConversation || {})
    };
    await setDoc(conversationRef, {
      isGroup: false, participants, participantNames, groupName: "",
      updatedAt: serverTimestamp(),
      ...(!existingConversation ? { lastMessage: "", createdAt: serverTimestamp(), lastMessageAt: serverTimestamp() } : {})
    }, { merge: true });
    hideModal("memberModal");
    if(stopMessageListener){stopMessageListener();stopMessageListener=null;}
    if(stopTypingListener){stopTypingListener();stopTypingListener=null;}
    activeConversationId=null; activeConversation=null;
    navigateToRoute("messages");
    selectConversation(conversation);
    $("#chatMobileBackBtn")?.focus({ preventScroll: true });
    return conversationId;
  } catch (error) { console.error("Could not start direct conversation", error); toast(friendlyError(error)); return null; }
  finally { openingDirectConversation = false; }
}

function refreshSelectedGroupMembers() {
  $("#groupMembers").value = [...selectedGroupMembers.values()].map(p => p.username).join(",");
  $("#groupSelectedMembers").innerHTML = selectedGroupMembers.size ? [...selectedGroupMembers.values()].map(p => `<span class="selected-member-chip">${esc(p.displayName || p.username)} <button type="button" data-unselect-group-member="${esc(p.uid)}" aria-label="Remove ${esc(p.displayName||p.username)}">×</button></span>`).join("") : "No members selected yet.";
  $("#groupSelectedMembers").querySelectorAll("[data-unselect-group-member]").forEach(b => b.onclick = () => { selectedGroupMembers.delete(b.dataset.unselectGroupMember); refreshSelectedGroupMembers(); });
}
async function searchGroupPicker() {
  if (!requireAccount()) return;
  const term = $("#groupMemberSearch").value.trim(); $("#groupMemberResults").innerHTML = '<p class="muted">Searching…</p>';
  try {
    const profiles = await searchPublicProfiles(term,100);
    $("#groupMemberResults").innerHTML = profiles.slice(0,24).map(p => `<button type="button" class="member-picker-option ${selectedGroupMembers.has(p.uid)?"chosen":""}" data-pick-group-member="${esc(p.uid)}"><span><b>${esc(p.displayName||"Member")}</b><small>@${esc(p.username||"member")} · ${esc(p.collegeShort||p.college||"College not listed")}</small></span><strong>${selectedGroupMembers.has(p.uid)?"Selected":"＋ Add"}</strong></button>`).join("") || '<p class="muted">No matching discoverable builders found.</p>';
    $("#groupMemberResults").querySelectorAll("[data-pick-group-member]").forEach(b => b.onclick = () => { const p=profiles.find(x=>x.uid===b.dataset.pickGroupMember); if(!p)return; if(selectedGroupMembers.has(p.uid))selectedGroupMembers.delete(p.uid); else if(selectedGroupMembers.size<10)selectedGroupMembers.set(p.uid,p); else toast("You can add up to 10 other members."); refreshSelectedGroupMembers(); searchGroupPicker(); });
  } catch (error) { $("#groupMemberResults").textContent = friendlyError(error); }
}
async function createGroupWithMembers(groupName, peopleToAdd, groupDescription="", groupPhotoUrl="") {
  if (!requireAccount()) return;
  const members = [{uid:currentUser.uid,...publicProfile}, ...peopleToAdd.filter(p=>p.uid!==currentUser.uid)];
  const unique = [...new Map(members.map(p=>[p.uid,p])).values()];
  if (unique.length < 2) { toast("Choose at least one other builder."); return; }
  if (unique.length > 11) { toast("A group can contain up to 11 members including you."); return; }
  if (!(await confirmInApp(`Have all ${unique.length - 1} selected member${unique.length === 2 ? "" : "s"} agreed to be added to “${groupName}”? Only continue after they have agreed.`,"Group invitation consent"))) {
    toast("No one was added. Ask members for permission first.");
    return;
  }
  const participants = unique.map(p=>p.uid);
  const participantNames = Object.fromEntries(unique.map(p=>[p.uid,p.displayName||"Member"]));
  const conversationRef = doc(collection(db,"conversations"));
  const safeDescription=String(groupDescription||"").trim().slice(0,300);const safePhoto=validUrl(groupPhotoUrl||"");
  await setDoc(conversationRef,{isGroup:true,groupName,groupDescription:safeDescription,groupPhotoUrl:safePhoto,participants,participantNames,createdBy:currentUser.uid,admins:[currentUser.uid],lastMessage:"Group created",createdAt:serverTimestamp(),updatedAt:serverTimestamp(),lastMessageAt:serverTimestamp()});
  const conversation = {id:conversationRef.id,isGroup:true,groupName,groupDescription:safeDescription,groupPhotoUrl:safePhoto,participants,participantNames,createdBy:currentUser.uid,admins:[currentUser.uid],lastMessage:"Group created",updatedAt:Date.now()};
  navigateToRoute("messages"); selectConversation(conversation); toast("Team chat created.");
}
async function createGroup(event) {
  event.preventDefault(); if (!requireAccount()) return;
  const groupName = $("#groupName").value.trim(); const msg = $("#groupMessage"); msg.textContent = "Creating your group…";
  const chosen = [...selectedGroupMembers.values()];
  const groupDescription = $("#groupDescription").value.trim(); const groupPhotoUrl = validUrl($("#groupPhotoUrl").value.trim());
  if (!groupName) { msg.textContent="Enter a group name."; return; }
  if (!chosen.length) { msg.textContent="Search and select at least one member."; return; }
  try {
    await createGroupWithMembers(groupName,chosen,groupDescription,groupPhotoUrl);
    hideModal("groupModal"); $("#groupForm").reset(); selectedGroupMembers.clear(); refreshSelectedGroupMembers();
  } catch (error) { console.error(error); msg.textContent = friendlyError(error); }
}
async function deleteCurrentGroup() {
  const c = activeConversation;
  if (!c?.isGroup || c.createdBy !== currentUser?.uid) {
    toast("Only the group creator can delete this group.");
    return;
  }
  const note = await promptInApp("Delete this group",`Type a short confirmation note explaining why you are deleting “${c.groupName || "this group"}”. This note is saved with the deletion.`,"","Reason for deletion");
  if (note === null) return;
  const confirmation = note.trim();
  if (confirmation.length < 8) {
    toast("Please enter a confirmation note of at least 8 characters.");
    return;
  }
  if (confirmation.length > 300) {
    toast("The confirmation note must be 300 characters or fewer.");
    return;
  }
  if (!(await confirmInApp(`Delete “${c.groupName || "this group"}” for all members? This cannot be undone.`,"Delete group permanently"))) return;
  try {
    await updateDoc(doc(db, "conversations", c.id), {
      deleted: true,
      deletedBy: currentUser.uid,
      deletionNote: confirmation,
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    hideModal("manageGroupModal");
    if (stopMessageListener) stopMessageListener();
    stopMessageListener = null;
    activeConversation = null;
    activeConversationId = null;
    currentMessages = [];
    $("#chatActive").hidden = true;
    $("#chatPlaceholder").hidden = false;
    toast("Group deleted for all members.");
  } catch (error) {
    console.error("Group deletion failed", error);
    toast(friendlyError(error));
  }
}

async function searchManageGroupMembers() {
  if (!activeConversation?.isGroup) return;
  const c=activeConversation; const canManage=c.createdBy===currentUser?.uid||(c.admins||[]).includes(currentUser?.uid);
  if(!canManage)return;
  const term=$("#manageGroupSearch").value.trim();
  try {
    const results=await searchPublicProfiles(term,100); const existing=new Set(c.participants||[]);
    $("#manageGroupSearchResults").innerHTML=results.filter(p=>!existing.has(p.uid)).slice(0,20).map(p=>`<button type="button" class="member-picker-option" data-add-group-member="${esc(p.uid)}"><span><b>${esc(p.displayName||"Member")}</b><small>@${esc(p.username||"member")} · ${esc(p.collegeShort||p.college||"College not listed")}</small></span><strong>＋ Add</strong></button>`).join("")||'<p class="muted">No new members match this search.</p>';
    $("#manageGroupSearchResults").querySelectorAll("[data-add-group-member]").forEach(b=>b.onclick=()=>addGroupMember(b.dataset.addGroupMember));
  }catch(error){$("#manageGroupSearchResults").textContent=friendlyError(error);}
}
function renderMatchedTeamResults(groups, needed, strategy) {
  if (!groups.length) return '<div class="team-match-empty"><span class="team-empty-icon">⌕</span><b>No matching builders yet</b><p>Try broader skills or invite more people to complete their profiles. Team suggestions improve as more builders add their skills and availability.</p></div>';
  const builderCount = groups.reduce((count, group) => count + group.length, 0);
  const strategyTitle = strategy === "balanced" ? "Balanced team allocation complete" : "Best-fit candidates ranked";
  const teamCards = groups.map((group, index) => {
    const covered = [...new Set(group.flatMap(person => person.matchedSkills || []))];
    const missing = needed.filter(skill => !covered.includes(skill));
    const coverage = needed.length ? Math.round(covered.length / needed.length * 100) : 0;
    const averageFit = Math.round(group.reduce((total, person) => total + person.matchScore, 0) / Math.max(1, group.length) * 100);
    const members = group.map(person => {
      const displayName = person.displayName || "Builder";
      const education = [person.collegeShort || person.college || "College not listed", person.collegeYear || person.studyYear ? `Year ${person.collegeYear || person.studyYear}` : ""].filter(Boolean).join(" · ");
      const skills = (person.skills || []).slice(0, 6);
      const matched = (person.matchedSkills || []).join(", ") || "Related skills";
      const related = person.relatedSkills?.length ? ` · Related: ${person.relatedSkills.join(", ")}` : "";
      const experience = Number(person.hackathonsParticipatedCount || 0);
      return `<label class="team-match-option">
        <input type="checkbox" data-team-match="${esc(person.uid)}" data-team-index="${index}" checked aria-label="Select ${esc(displayName)} for team ${index + 1}">
        <span class="team-member-avatar" aria-hidden="true">${esc(initials(displayName))}</span>
        <span class="team-member-copy">
          <span class="team-member-heading"><b>${esc(displayName)}</b><strong class="team-fit-pill">${Math.round(person.matchScore * 100)}% fit</strong></span>
          <span class="team-member-meta">@${esc(person.username || "member")} <i>·</i> ${esc(education)}${experience ? ` · ${experience} hackathons` : " · New builder"}</span>
          ${skills.length ? `<span class="team-member-skills">${skills.map(skill => `<i>${esc(skill)}</i>`).join("")}</span>` : ""}
          <span class="team-member-match"><b>Matched:</b> ${esc(matched)}${esc(related)}</span>
        </span>
      </label>`;
    }).join("");
    return `<section class="generated-team" aria-label="Suggested team ${index + 1}">
      <div class="generated-team-head">
        <div class="team-heading-copy"><span class="team-card-kicker">TEAM ${String(index + 1).padStart(2, "0")}</span><h3>Suggested team ${index + 1}</h3><p>${group.length + 1} members including you <i>·</i> ${averageFit}% average fit</p></div>
        <div class="team-balance-score"><b>${covered.length}/${needed.length}</b><span>roles covered</span></div>
      </div>
      <div class="team-coverage"><div class="team-coverage-bar" role="progressbar" aria-label="Role coverage" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${coverage}"><span style="width:${coverage}%"></span></div><small>${covered.length ? covered.map(esc).join(" · ") : "No required roles covered"}${missing.length ? `<em>Still needed: ${missing.map(esc).join(", ")}</em>` : ""}</small></div>
      <div class="team-match-options">${members}</div>
    </section>`;
  }).join("");
  return `<div class="team-match-summary"><div class="team-summary-copy"><span class="team-summary-kicker">MATCHING COMPLETE</span><b>${strategyTitle}</b><small>Suggestions are profile-based estimates, not guarantees. Review availability and confirm consent before creating a chat.</small></div><div class="team-summary-stats"><div><strong>${groups.length}</strong><span>Team${groups.length === 1 ? "" : "s"}</span></div><div><strong>${builderCount}</strong><span>Builder matches</span></div></div></div>${teamCards}`;
}

async function runSmartTeamMatch(event) {
  event.preventDefault(); if(!requireAccount())return;
  if(!publicProfile){toast("Complete your profile first so team matching has your skills.");return;}
  const needed=normalizedList($("#teamNeededSkills").value);
  const size=Number($("#teamSize").value)||4;
  const teamCount=Math.min(10,Math.max(1,Number($("#teamCount")?.value)||1));
  const name=$("#teamProjectName").value.trim();
  const preferredCollege=String($("#teamCollege")?.value||"").trim().toLowerCase();
  const preferredYear=String($("#teamCollegeYear")?.value||"").trim().toLowerCase();
  const preferredCountry=String($("#teamCountry")?.value||"").trim().toLowerCase();
  const preferredAvailability=String($("#teamAvailability")?.value||"any");
  const preferredLanguage=String($("#teamLanguage")?.value||"").trim().toLowerCase();
  const experiencePreference=String($("#teamExperience")?.value||"any");
  if(!needed.length){toast("Add the skills or roles you need.");return;}
  $("#teamMatchResults").innerHTML='<div class="team-match-loading"><span class="team-match-orbit"><i></i><b></b><em></em></span><strong>Finding your people</strong><small>Comparing skills, roles, interests and availability…</small><div class="team-match-loading-bar"><span></span></div></div>';
  $("#teamMatchResults").classList.add("is-matching");
  $("#createMatchedTeamBtn").hidden=true; matchedTeamCandidates=[];
  try{
    const profiles=await searchPublicProfiles("",5000);
    await new Promise(resolve=>setTimeout(resolve,420));
    const synonyms={
      "react":["reactjs","frontend","javascript"],"reactjs":["react","frontend","javascript"],
      "javascript":["js","frontend","react"],"typescript":["javascript","frontend"],
      "python":["django","flask","fastapi","machine learning"],"machine learning":["ml","python","ai"],
      "ml":["machine learning","ai","python"],"ai":["artificial intelligence","machine learning","ml"],
      "ui/ux":["ui","ux","figma","design"],"design":["ui/ux","figma","product design"],
      "backend":["api","node","node.js","server"],"node.js":["node","backend","express"],
      "supabase":["supabase","authentication","google cloud"],"data science":["analytics","python","sql"]
    };
    const expand = skill => [skill,...(synonyms[skill]||[])].map(x=>x.toLowerCase());
    const poolOnlyOpen=$("#teamCandidatePool")?.value==="open";
    const preferredMode=$("#teamPreferredMode")?.value||"any";
    const strategy=$("#teamMatchStrategy")?.value||"balanced";
    const projectBrief=String($("#teamProjectBrief")?.value||"").toLowerCase();
    const scored=profiles.filter(p=>!poolOnlyOpen||p.lookingForTeam).map(p=>{
      const fields=[...(p.skills||[]),...(p.rolesInterested||[]),...(p.interests||[]),p.bio||""].join(" ").toLowerCase();
      const matched=needed.filter(skill=>expand(skill).some(alias=>fields.includes(alias)));
      const collegeBonus=preferredCollege && String(p.college||"").toLowerCase().includes(preferredCollege) ? 0.08 : 0;
      const yearBonus=preferredYear && String(p.collegeYear||p.studyYear||p.yearOfStudy||"").toLowerCase()===preferredYear ? 0.04 : 0;
      const modeBonus=preferredMode!=="any"&&String(p.preferredMode||"").toLowerCase()===preferredMode.toLowerCase()?0.06:0;
      const countryText=String(p.country||p.location||"").toLowerCase();
      const countryBonus=preferredCountry&&countryText.includes(preferredCountry)?0.08:0;
      const availabilityText=String(p.availability||p.preferredAvailability||"").toLowerCase();
      const availabilityBonus=preferredAvailability!=="any"&&availabilityText.includes(preferredAvailability)?0.05:0;
      const languageText=[...(p.languages||[]),p.language||""].join(" ").toLowerCase();
      const languageBonus=preferredLanguage&&languageText.includes(preferredLanguage)?0.04:0;
      const hackathonExperience=Number(p.hackathonCount||p.hackathonsParticipated||0);
      const experienceBonus=experiencePreference==="beginner"&&hackathonExperience<=2?0.05:experiencePreference==="experienced"&&hackathonExperience>=3?0.05:0;
      const briefTokens=projectBrief.split(/[^a-z0-9+#.]+/).filter(x=>x.length>3).slice(0,30);
      const briefMatches=briefTokens.filter(token=>fields.includes(token)).length;
      const briefBonus=briefTokens.length?Math.min(.08,briefMatches/briefTokens.length*.08):0;
      const score=Math.min(1,matched.length/needed.length+collegeBonus+yearBonus+modeBonus+briefBonus+countryBonus+availabilityBonus+languageBonus+experienceBonus);
      return {...p,matchScore:score,matchedSkills:matched,relatedSkills:(p.skills||[]).filter(s=>!matched.some(m=>expand(m).includes(String(s).toLowerCase())) && needed.some(m=>expand(m).some(a=>String(s).toLowerCase().includes(a))))};
    }).filter(p=>p.matchScore>0).sort((a,b)=>b.matchScore-a.matchScore||overlapScore(b)-overlapScore(a));
    const required=teamCount*(size-1);
    matchedTeamCandidates=scored.slice(0,Math.max(required,required*3));
    let groups=[];
    if(strategy==="best-fit"||strategy==="manual"){
      for(let i=0;i<teamCount;i++){const group=matchedTeamCandidates.slice(i*(size-1),(i+1)*(size-1));if(group.length)groups.push(group);}
    }else{
      groups=Array.from({length:teamCount},()=>[]);const remaining=[...matchedTeamCandidates];
      for(let slot=0;slot<size-1;slot++)for(let teamIndex=0;teamIndex<teamCount;teamIndex++){
        if(!remaining.length)break;const covered=new Set(groups[teamIndex].flatMap(p=>p.matchedSkills));
        remaining.sort((a,b)=>{const gainA=a.matchedSkills.filter(x=>!covered.has(x)).length;const gainB=b.matchedSkills.filter(x=>!covered.has(x)).length;return (gainB*.24+b.matchScore)-(gainA*.24+a.matchScore);});
        const chosen=remaining.shift();if(chosen)groups[teamIndex].push(chosen);
      }
      groups=groups.filter(g=>g.length);
    }
    const actual=groups.length;
    $("#teamMatchResults").innerHTML = renderMatchedTeamResults(groups, needed, strategy);
    $("#teamMatchResults").classList.remove("is-matching");
    $("#teamMatchResults").dataset.teamName=name;
    $("#teamMatchResults").dataset.teamCount=String(actual);
    $("#createMatchedTeamBtn").hidden=!groups.length;
    $("#createMatchedTeamBtn").textContent=actual>1?`Create ${actual} suggested team chats →`:"Create team chat →";
  }catch(error){$("#teamMatchResults").classList.remove("is-matching");$("#teamMatchResults").textContent=friendlyError(error);}
}
async function createMatchedTeam() {
  const sections=[...$("#teamMatchResults").querySelectorAll(".generated-team")];
  const teams=sections.map((section,index)=>({
    index,
    members:[...section.querySelectorAll("[data-team-match]:checked")].map(b=>matchedTeamCandidates.find(p=>p.uid===b.dataset.teamMatch)).filter(Boolean)
  })).filter(team=>team.members.length);
  if(!teams.length){toast("Select at least one builder for a team.");return;}
  if(!(await confirmInApp(`Create ${teams.length} separate team chat${teams.length===1?"":"s"}? Selected members will be added immediately. Confirm that each person has agreed to be added.`,"Create matched teams")))return;
  try{
    for(let i=0;i<teams.length;i++){
      const suffix=teams.length>1?` · Team ${i+1}`:"";
      await createGroupWithMembers((($("#teamProjectName").value.trim()||"HackStop project team")+suffix).slice(0,60),teams[i].members);
    }
    hideModal("teamBuilderModal");
    toast(`${teams.length} team chat${teams.length===1?"":"s"} created.`);
  }catch(error){toast(friendlyError(error));}
}

function renderMyProfile() {
  const panel = $("#myProfilePanel");
  if (!currentUser || !publicProfile) {
    const viewPublicButton = $("#viewPublicProfileBtn");
    if (viewPublicButton) { viewPublicButton.hidden = true; viewPublicButton.disabled = true; }
    panel.innerHTML = `<div class="profile-empty"><div class="placeholder-icon">◎</div><h3>${currentUser ? "Build your builder profile." : "Your profile starts here."}</h3><p>${currentUser ? "Start with your name and username. Add skills, education and links whenever you are ready." : "Sign in to create a profile and connect with other builders."}</p><button class="btn btn-primary" id="profileStartInline">${currentUser ? "Build my profile" : "Sign in to create profile"}</button></div>`;
    $("#profileStartInline").onclick = () => currentUser ? openProfileEditor(false) : openAuth();
    return;
  }
  const p = publicProfile;
  const viewPublicButton = $("#viewPublicProfileBtn");
  if (viewPublicButton) { viewPublicButton.hidden = !p.username; viewPublicButton.disabled = !p.username; }
  const skills = p.skills || [];
  const roles = p.rolesInterested || [];
  const interests = p.interests || [];
  const completedFields = [p.displayName,p.username,p.college,p.course,p.studyLevel,p.bio,skills.length,roles.length,interests.length,p.graduationYear,p.github||p.linkedin||p.portfolio].filter(Boolean).length;
  const completion = Math.round(completedFields / 11 * 100);
  panel.innerHTML = `<div class="profile-overview">
    <div class="avatar avatar-profile">${profileAvatarUrl(p, currentUser?.photoURL) ? `<img src="${esc(profileAvatarUrl(p, currentUser?.photoURL))}" alt="Profile photo" referrerpolicy="no-referrer">` : esc(initials(p.displayName))}</div>
    <div class="profile-main">
      <div class="profile-name-line"><div><div class="eyebrow">${p.profileVisibility === "private" ? "YOUR PRIVATE BUILDER PROFILE" : p.profileVisibility === "followers" ? "YOUR FOLLOWERS-ONLY BUILDER PROFILE" : "YOUR PUBLIC BUILDER PROFILE"}</div><h3>${esc(p.displayName)}</h3><span>@${esc(p.username)}</span></div>${p.lookingForTeam ? '<span class="open-pill">Open to teammates</span>' : ''}</div>
      ${p.statusText ? `<p class="profile-status-text">${esc(p.statusText)}</p>` : ""}<p>${esc(p.bio || "Add a short introduction to help teammates understand what you build.")}</p>
      ${p.profileVisibility !== "public" ? `<p class="privacy-state-note">${p.profileVisibility === "private" ? "Private profile · approved followers only can see your shared details." : "Followers-only profile · people must request to follow before seeing your posts and details."} This profile is not shown in the public directory.</p>` : ''}
      <div class="profile-completion"><div><b>Profile completeness</b><strong>${completion}%</strong></div><span class="profile-completion-track"><i style="width:${completion}%"></i></span><small>A complete profile helps teammates understand your strengths before they contact you.</small></div>
      <div class="profile-detail-grid">
        <section class="profile-detail-card"><small>MEMBER SINCE</small><b>${p.joinedAt ? esc(new Date(tsMillis(p.joinedAt)).toLocaleDateString(undefined,{month:"long",year:"numeric"})) : "HackTheta member"}</b><span>@${esc(p.username)}</span></section>
        <section class="profile-detail-card"><small>HACKATHON EXPERIENCE</small><b>${Number(p.hackathonsParticipatedCount || 0)} participated</b><span>Private entries are included in your own count</span></section>
        <section class="profile-detail-card"><small>BUILDER NETWORK</small><b>${Number(profileStats?.followers ?? builderFollows.filter(row => row.followingUid === currentUser?.uid).length)} followers</b><span>Following ${Number(profileStats?.following ?? builderFollows.filter(row => row.followerUid === currentUser?.uid).length)} builders</span></section>
        <section class="profile-detail-card"><small>EDUCATION</small><b>${esc(p.college || "College not added")}</b><span>${esc([p.collegeShort,p.course].filter(Boolean).join(" · ") || "Course not added")}</span><span>${esc([p.studyLevel,p.graduationYear ? `Class of ${p.graduationYear}` : ""].filter(Boolean).join(" · ") || "Study level not added")}</span></section>
        <section class="profile-detail-card"><small>COLLABORATION</small><b>${esc(p.availability || "Availability not added")}</b><span>Preferred format: ${esc(p.preferredMode || "Any format")}</span><span>${p.lookingForTeam ? "Open to teammate invitations" : "Not currently looking for a team"}</span></section>
        <section class="profile-detail-card"><small>LOCATION</small><b>${esc([p.city,p.country].filter(Boolean).join(", ") || "Location not added")}</b><span>Visible according to your profile privacy settings</span></section>
        <section class="profile-detail-card"><small>CONTACT VISIBILITY</small><b>${p.profileVisibility === "private" ? "Private profile" : p.profileVisibility === "followers" ? "Followers-only profile" : "Community profile"}</b><span>Email: ${p.publicEmail ? "Shared publicly" : "Private"}</span><span>Phone: ${p.publicPhone ? "Shared publicly" : "Private"}</span></section>
      </div>
      <h4>Skills</h4><div class="skill-tags">${skills.map(s => `<span>${esc(s)}</span>`).join("") || '<span>Add the skills you use</span>'}</div>
      <h4>Interested roles</h4><div class="skill-tags">${roles.map(s => `<span>${esc(s)}</span>`).join("") || '<span>Add roles you want to explore</span>'}</div>
      <h4>Interests & domains</h4><div class="skill-tags">${interests.map(s => `<span>${esc(s)}</span>`).join("") || '<span>Add domains that motivate you</span>'}</div>
      <div class="member-links">${p.github ? `<a href="${esc(validUrl(p.github))}" target="_blank" rel="noopener">GitHub ↗</a>` : ""}${p.linkedin ? `<a href="${esc(validUrl(p.linkedin))}" target="_blank" rel="noopener">LinkedIn ↗</a>` : ""}${p.portfolio ? `<a href="${esc(validUrl(p.portfolio))}" target="_blank" rel="noopener">Portfolio ↗</a>` : ""}</div>
    </div>
  </div>
  <section class="profile-activity" aria-label="Your HackTheta activity">
    <div class="profile-activity-heading"><div><div class="eyebrow">YOUR PROGRESS</div><h3>Builder activity & impact</h3><p>Track the work you publish and the impact you make in the community.</p></div><span class="profile-points-total"><b>${Number(profileStats?.points || 0).toLocaleString()}</b><small>BUILD POINTS</small></span></div>
    <div class="profile-stats-grid">
      <article class="profile-stat-card"><span>BUILDS</span><b>${Number(profileStats?.builds ?? builderPosts.filter(row => row.ownerUid === currentUser?.uid).length).toLocaleString()}</b><small>Build updates published</small></article>
      <article class="profile-stat-card"><span>PROJECTS</span><b>${Number(profileStats?.projects ?? 0).toLocaleString()}</b><small>Project showcases</small></article>
      <article class="profile-stat-card"><span>POSTS</span><b>${Number(profileStats?.posts ?? 0).toLocaleString()}</b><small>Community posts</small></article>
      <article class="profile-stat-card"><span>LIKES RECEIVED</span><b>${Number(profileStats?.likesReceived ?? 0).toLocaleString()}</b><small>Upvotes across your work</small></article>
      <article class="profile-stat-card"><span>COMMENTS RECEIVED</span><b>${Number(profileStats?.commentsReceived ?? 0).toLocaleString()}</b><small>Community conversations</small></article>
      <article class="profile-stat-card"><span>HACKATHONS</span><b>${Number(profileStats?.hackathons ?? (hackathonHistory.length || p.hackathonsParticipatedCount || 0)).toLocaleString()}</b><small>Participation records</small></article>
      <article class="profile-stat-card"><span>FOLLOWERS</span><b>${Number(profileStats?.followers ?? 0).toLocaleString()}</b><small>Builders following you</small></article>
      <article class="profile-stat-card"><span>FOLLOWING</span><b>${Number(profileStats?.following ?? 0).toLocaleString()}</b><small>Builders in your network</small></article>
    </div>
    <div class="profile-achievement-strip"><span><b>${Number(profileStats?.achievements?.winners || 0)}</b> Wins</span><span><b>${Number(profileStats?.achievements?.finalists || 0)}</b> Finalist results</span><span><b>${Number(profileStats?.achievements?.otherRecognition || 0)}</b> Other recognitions</span></div>
    <div class="profile-points-breakdown"><div><b>How your points are earned</b><small>Activity score · not a competition ranking</small></div><div class="points-breakdown-grid">
      <span>Build updates <b>${Number(profileStats?.pointsBreakdown?.builds || 0).toLocaleString()} pts</b></span>
      <span>Project showcases <b>${Number(profileStats?.pointsBreakdown?.projects || 0).toLocaleString()} pts</b></span>
      <span>Community posts <b>${Number(profileStats?.pointsBreakdown?.posts || 0).toLocaleString()} pts</b></span>
      <span>Likes received <b>${Number(profileStats?.pointsBreakdown?.likes || 0).toLocaleString()} pts</b></span>
      <span>Hackathon participation <b>${Number(profileStats?.pointsBreakdown?.hackathons || 0).toLocaleString()} pts</b></span>
      <span>Achievements <b>${Number(profileStats?.pointsBreakdown?.achievements || 0).toLocaleString()} pts</b></span>
    </div><p>Earn 100 points per build, 60 per project showcase, 20 per community post, 5 per like, and 50 per hackathon. Winners, finalists and special recognitions earn additional points.</p></div>
  </section>`;
}

async function loadProjects() {
  if (!currentUser || !db) { renderProjects([]); return; }
  try { const snap = await getDocs(query(collection(db, "projects"), where("ownerUid", "==", currentUser.uid), limit(50))); renderProjects(snap.docs.map(d => ({ id:d.id, ...d.data() })).sort((a,b) => tsMillis(b.createdAt) - tsMillis(a.createdAt))); }
  catch (error) { console.error(error); $("#myProjects").innerHTML = '<div class="empty-note">Could not load projects. Check Supabase database rules.</div>'; }
}
function renderProjects(projects) {
  const grid = $("#myProjects");
  if (!projects.length) { grid.innerHTML = `<div class="empty-note">${currentUser ? "No projects added yet. Use Add project to publish your work." : "Sign in to create your project showcase."}</div>`; return; }
  grid.innerHTML = projects.map(p => `<article class="project-card"><div class="project-card-top"><span class="project-mark">✳</span><span class="project-visibility">${p.visibility === "public" ? "PUBLIC" : "PRIVATE"}</span></div><h3>${esc(p.title || "Untitled project")}</h3><p>${esc(p.description || "")}</p><div class="skill-tags">${(p.techStack || []).map(t => `<span>${esc(t)}</span>`).join("")}</div><div class="member-links">${p.projectUrl ? `<a href="${esc(validUrl(p.projectUrl))}" target="_blank" rel="noopener">Live project ↗</a>` : ""}${p.githubUrl ? `<a href="${esc(validUrl(p.githubUrl))}" target="_blank" rel="noopener">GitHub ↗</a>` : ""}</div><div class="project-card-actions"><button class="btn btn-outline btn-small" type="button" data-share-project="${esc(p.id)}">↗ Share</button><button class="text-danger" data-delete-project="${esc(p.id)}">Delete project</button></div></article>`).join("");
  grid.querySelectorAll("[data-delete-project]").forEach(b => b.onclick = () => deleteProject(b.dataset.deleteProject));
  grid.querySelectorAll("[data-share-project]").forEach(b => b.onclick = () => shareProject(b.dataset.shareProject));
}
function shareProject(projectId) {
  const card = $(`[data-share-project="${CSS.escape(projectId)}"]`)?.closest(".project-card");
  const projectTitle = card?.querySelector("h3")?.textContent || "HackTheta project";
  // Project records are loaded into the profile showcase. The DOM card supplies safe display text;
  // links are re-read from its visible anchors rather than trusting arbitrary markup.
  const links = [...(card?.querySelectorAll(".member-links a") || [])].map(a => validUrl(a.href)).filter(Boolean);
  const profileUrl = publicProfile?.username ? `${location.origin}/@${encodeURIComponent(publicProfile.username)}` : `${location.origin}/profile`;
  const projectUrl = links[0] || profileUrl;
  const description = card?.querySelector("p")?.textContent?.slice(0, 500) || "A project shared by a HackTheta builder.";
  const visibility = card?.querySelector(".project-visibility")?.textContent?.trim().toLowerCase() || "private";
  openShareMenu({ type: "project", title: projectTitle, description, url: projectUrl, visibility });
}
async function createProject(event) {
  event.preventDefault(); if (!requireAccount()) return;
  const msg = $("#projectMessage"); msg.textContent = "Publishing…";
  try {
    await addDoc(collection(db, "projects"), {
      ownerUid: currentUser.uid, ownerName: publicProfile?.displayName || currentUser.displayName || "Member",
      title: $("#projectName").value.trim(), description: $("#projectDescription").value.trim(),
      techStack: listFrom($("#projectTech").value), projectUrl: validUrl($("#projectUrl").value),
      githubUrl: validUrl($("#projectGithub").value), visibility: $("#projectVisibility").value,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    hideModal("projectModal"); $("#projectForm").reset(); loadProjects(); void loadProfileStats(); toast("Project saved.");
  } catch (error) { msg.textContent = friendlyError(error); }
}
async function deleteProject(id) {
  if (!requireAccount() || !(await confirmInApp("Delete this project from your showcase? This action cannot be undone.","Delete project"))) return;
  try { await deleteDoc(doc(db, "projects", id)); loadProjects(); toast("Project deleted."); }
  catch (error) { toast(friendlyError(error)); }
}

const openPostCommentIds = new Set();
const postCount = (rows, postId) => rows.filter(row => row.postId === postId).length;
const safeExternalLink = (url, label) => {
  const href = validUrl(url);
  return href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>` : "";
};
function builderPostLinks(post) {
  return [
    safeExternalLink(post.demoUrl, "Live demo"),
    safeExternalLink(post.repositoryUrl, "Source code"),
    safeExternalLink(post.deckUrl, "Pitch deck"),
    safeExternalLink(post.videoUrl, "Video demo"),
    safeExternalLink(post.docsUrl, "Documentation"),
    safeExternalLink(post.otherUrl, "More links")
  ].filter(Boolean).join("");
}
function renderBuilderPostCard(post, repost = null) {
  const postId = post.id;
  const privatePost = post.visibility === "private";
  const votes = postCount(builderPostVotes, postId);
  const comments = builderPostComments.filter(row => row.postId === postId).sort((a, b) => tsMillis(b.createdAt) - tsMillis(a.createdAt));
  const commentCountLabel = post.commentCount != null ? Number(post.commentCount) : builderCommentsLoaded.has(postId) ? comments.length : "Comments";
  const voted = builderPostVotes.some(row => row.postId === postId && row.userUid === currentUser?.uid);
  const saved = builderPostSaves.some(row => row.postId === postId && row.userUid === currentUser?.uid);
  const reposted = builderPostReposts.some(row => row.postId === postId && row.userUid === currentUser?.uid);
  const isMine = post.ownerUid === currentUser?.uid;
  const opened = openPostCommentIds.has(postId);
  const imageUrl = validUrl(post.imageUrl);
  const author = post.ownerName || "HackTheta builder";
  const when = tsMillis(repost?.createdAt || post.createdAt);
  const whenText = when ? new Date(when).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "Recently";
  const commentMarkup = opened && !privatePost ? `<div class="builder-post-comments"><div class="builder-comment-list">${builderCommentsLoading.has(postId) ? '<p class="builder-no-comments">Loading comments…</p>' : comments.length ? comments.map(comment => `<article class="builder-comment"><div class="builder-comment-avatar">${esc(initials(comment.authorName))}</div><div class="builder-comment-copy"><b>${esc(comment.authorName || "Builder")}</b><p>${esc(comment.body || "")}</p><small>${tsMillis(comment.createdAt) ? new Date(tsMillis(comment.createdAt)).toLocaleString() : "Just now"}</small></div>${comment.ownerUid === currentUser?.uid ? `<button type="button" class="builder-comment-delete" data-delete-post-comment="${esc(comment.id)}" aria-label="Delete comment">×</button>` : ""}</article>`).join("") : '<p class="builder-no-comments">Be the first to leave a thoughtful comment.</p>'}</div><form class="builder-comment-form" data-post-comment-form="${esc(postId)}"><textarea maxlength="1200" rows="2" required placeholder="Add a constructive comment…"></textarea><button class="btn btn-primary btn-small" type="submit">Comment</button></form></div>` : "";
  return `<article class="builder-post-card" id="builder-post-${esc(postId)}">
    ${repost ? `<div class="builder-repost-note">↻ ${esc(repost.userName || "A builder")} reposted this</div>` : ""}
    <div class="builder-post-author"><div class="builder-post-avatar">${post.ownerAvatar ? `<img src="${esc(validUrl(post.ownerAvatar))}" alt="" loading="lazy" referrerpolicy="no-referrer">` : esc(initials(author))}</div><div class="builder-post-author-copy"><b>${esc(author)}</b><small>@${esc(post.ownerUsername || "builder")} · ${esc(whenText)}</small></div><div class="builder-post-badges"><span>${esc(post.category || "Project")}</span>${post.lookingForTeam ? '<span class="builder-looking-badge">Open to collaborators</span>' : ""}${privatePost ? '<span>Private</span>' : ""}</div></div>
    <div class="builder-post-content"><h3>${esc(post.title || "Untitled build")}</h3>${post.tagline ? `<p class="builder-post-tagline">${esc(post.tagline)}</p>` : ""}<p class="builder-post-body">${esc(post.body || "").replace(/\n/g, "<br>")}</p>${imageUrl ? `<a class="builder-post-cover-link" href="${esc(imageUrl)}" target="_blank" rel="noopener noreferrer"><img class="builder-post-cover" src="${esc(imageUrl)}" alt="${esc(post.title || "Project image")}" loading="lazy"></a>` : ""}<div class="builder-post-meta"><span>${esc(post.stage || "Building")}</span>${(post.techStack || []).slice(0, 10).map(tag => `<span>${esc(tag)}</span>`).join("")}</div><div class="builder-post-links">${builderPostLinks(post)}</div></div>
    <div class="builder-post-stats"><span>▲ ${votes} upvote${votes === 1 ? "" : "s"}</span><span>${typeof commentCountLabel === "number" ? `${commentCountLabel} comment${commentCountLabel === 1 ? "" : "s"}` : commentCountLabel}</span><span>${postCount(builderPostReposts, postId)} repost${postCount(builderPostReposts, postId) === 1 ? "" : "s"}</span></div>
    <div class="builder-post-actions"><button type="button" class="${voted ? "is-active" : ""}" data-post-upvote="${esc(postId)}" aria-pressed="${voted}" ${privatePost ? "disabled" : ""}>▲ Upvote</button><button type="button" class="${opened ? "is-active" : ""}" data-post-comments="${esc(postId)}" aria-expanded="${opened}" ${privatePost ? "disabled" : ""}>▤ Comment</button><button type="button" data-post-repost="${esc(postId)}" class="${reposted ? "is-active" : ""}" ${privatePost ? "disabled" : ""}>↻ Repost</button><button type="button" data-post-save="${esc(postId)}" class="${saved ? "is-active" : ""}" ${privatePost ? "disabled" : ""}>${saved ? "▣ Saved" : "▢ Save"}</button><button type="button" data-post-share="${esc(postId)}">↗ Share</button>${isMine ? `<button type="button" data-edit-builder-post="${esc(postId)}">Edit</button><button type="button" class="builder-post-delete" data-delete-builder-post="${esc(postId)}">Delete</button>` : ""}</div>
    ${commentMarkup}
  </article>`;
}
function renderBuilderFeed() {
  const list = $("#builderFeedList");
  if (!list) return;
  const visiblePosts = builderPosts.filter(post => post.visibility !== "private" || post.ownerUid === currentUser?.uid);
  const postById = new Map(visiblePosts.map(post => [post.id, post]));
  let items = visiblePosts.map(post => ({ post, repost: null, time: tsMillis(post.createdAt) }));
  for (const repost of builderPostReposts) {
    const post = postById.get(repost.postId);
    if (post && post.visibility !== "private") items.push({ post, repost, time: tsMillis(repost.createdAt) });
  }
  if (builderFeedFilter === "mine") items = items.filter(item => item.post.ownerUid === currentUser?.uid || item.repost?.userUid === currentUser?.uid);
  if (builderFeedFilter === "saved") items = items.filter(item => builderPostSaves.some(row => row.postId === item.post.id && row.userUid === currentUser?.uid));
  if (builderFeedFilter === "following") { const followed = new Set(builderFollows.filter(row => row.followerUid === currentUser?.uid).map(row => row.followingUid)); items = items.filter(item => followed.has(item.post.ownerUid)); }
  if (builderFeedFilter === "top") items.sort((a,b) => postCount(builderPostVotes,b.post.id) - postCount(builderPostVotes,a.post.id) || b.time-a.time);
  else items.sort((a,b) => b.time-a.time);
  const unique = new Set();
  items = items.filter(item => { const key = `${item.post.id}:${item.repost?.id || "original"}`; if (unique.has(key)) return false; unique.add(key); return true; });
  list.innerHTML = items.length ? items.map(item => renderBuilderPostCard(item.post, item.repost)).join("") : `<div class="empty-note">${builderFeedFilter === "mine" ? "You haven't shared a build yet. Publish your first project update." : builderFeedFilter === "saved" ? "You haven't saved any public posts yet. Use Save on a project to keep it here." : builderFeedFilter === "following" ? "Your feed is quiet. Follow builders from the People directory to see their launches here." : "No builder posts yet. Be the first to ship something to the community."}</div>`;
  const myList = $("#myBuilderPosts");
  if (myList) {
    const mine = builderPosts.filter(post => post.ownerUid === currentUser?.uid).sort((a,b) => tsMillis(b.createdAt)-tsMillis(a.createdAt));
    myList.innerHTML = mine.length ? mine.map(post => renderBuilderPostCard(post)).join("") : '<div class="empty-note">Your published posts will appear here.</div>';
  }
  for (const root of [list, myList].filter(Boolean)) {
    root.querySelectorAll("[data-post-upvote]").forEach(button => button.addEventListener("click", () => toggleBuilderPostVote(button.dataset.postUpvote)));
    root.querySelectorAll("[data-post-comments]").forEach(button => button.addEventListener("click", () => toggleBuilderPostComments(button.dataset.postComments)));
    root.querySelectorAll("[data-post-repost]").forEach(button => button.addEventListener("click", () => repostBuilderPost(button.dataset.postRepost)));
    root.querySelectorAll("[data-post-save]").forEach(button => button.addEventListener("click", () => toggleSaveBuilderPost(button.dataset.postSave)));
    root.querySelectorAll("[data-post-share]").forEach(button => button.addEventListener("click", () => shareBuilderPost(button.dataset.postShare)));
    root.querySelectorAll("[data-edit-builder-post]").forEach(button => button.addEventListener("click", () => editBuilderPost(button.dataset.editBuilderPost)));
    root.querySelectorAll("[data-delete-builder-post]").forEach(button => button.addEventListener("click", () => deleteBuilderPost(button.dataset.deleteBuilderPost)));
    root.querySelectorAll("[data-post-comment-form]").forEach(form => form.addEventListener("submit", submitBuilderPostComment));
    root.querySelectorAll("[data-delete-post-comment]").forEach(button => button.addEventListener("click", () => deleteBuilderPostComment(button.dataset.deletePostComment)));
  }
}
async function loadBuilderFeed({ force = false } = {}) {
  if (!currentUser || !db || feedLoadInProgress) return;
  if (!force && builderPosts.length && Date.now() - lastBuilderFeedLoadedAt < 90_000) {
    renderBuilderFeed();
    return;
  }
  feedLoadInProgress = true;
  const list = $("#builderFeedList");
  if (builderPosts.length) renderBuilderFeed();
  else if (list) list.innerHTML = '<div class="loading-card">Loading builder posts…</div>';
  const cacheKey = `hv-builder-feed-v3:${currentUser.uid}`;
  try {
    if (!builderPosts.length) {
      try {
        const cached = JSON.parse(sessionStorage.getItem(cacheKey) || "null");
        if (cached?.savedAt && Date.now() - cached.savedAt < 5 * 60 * 1000 && Array.isArray(cached.posts)) {
          builderPosts = cached.posts;
          builderPostVotes = cached.votes || [];
          builderPostReposts = cached.reposts || [];
          builderPostComments = cached.comments || [];
          builderPostSaves = cached.saves || [];
          builderFollows = cached.follows || [];
          builderCommentsLoaded = new Set(cached.loadedCommentPostIds || []);
          lastBuilderFeedLoadedAt = cached.savedAt;
          renderBuilderFeed();
        }
      } catch {}
    }
    const postsSnap = await getDocs(query(collection(db, "builderPosts"), orderBy("createdAt", "desc"), limit(60)));
    builderPosts = postsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    // Paint the actual build cards immediately, and persist this first page before
    // waiting for optional engagement/follow metadata reads.
    lastBuilderFeedLoadedAt = Date.now();
    const writeBuilderFeedCache = () => {
      try { sessionStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), posts: builderPosts, votes: builderPostVotes, reposts: builderPostReposts, comments: builderPostComments, loadedCommentPostIds: [...builderCommentsLoaded], saves: builderPostSaves, follows: builderFollows })); } catch {}
    };
    renderBuilderFeed();
    writeBuilderFeedCache();
    const postIds = builderPosts.map(post => post.id);
    const chunks = [];
    for (let index = 0; index < postIds.length; index += 30) chunks.push(postIds.slice(index, index + 30));
    // Only fetch the compact engagement needed for the first paint. Comments are
    // fetched per post when a member opens that thread.
    const relatedReadPromises = chunks.flatMap(ids => [
      getDocs(query(collection(db, "builderPostVotes"), where("postId", "in", ids), limit(1200))).then(snapshot => ({ kind: "votes", snapshot })),
      getDocs(query(collection(db, "builderReposts"), where("postId", "in", ids), limit(600))).then(snapshot => ({ kind: "reposts", snapshot }))
    ]);
    const savesRead = getDocs(query(collection(db, "builderPostSaves"), where("userUid", "==", currentUser.uid), limit(500)));
    const followersRead = getDocs(query(collection(db, "builderFollows"), where("followerUid", "==", currentUser.uid), limit(500)));
    const followedByRead = getDocs(query(collection(db, "builderFollows"), where("followingUid", "==", currentUser.uid), limit(500)));
    // Engagement is helpful, but it must never hold the first-page posts hostage
    // when a secondary table is slow or temporarily unavailable.
    const memberUid = currentUser.uid;
    const engagementPromise = Promise.all([
      Promise.allSettled(relatedReadPromises),
      savesRead.then(value => ({ status: "fulfilled", value })).catch(reason => ({ status: "rejected", reason })),
      followersRead.then(value => ({ status: "fulfilled", value })).catch(reason => ({ status: "rejected", reason })),
      followedByRead.then(value => ({ status: "fulfilled", value })).catch(reason => ({ status: "rejected", reason }))
    ]);
    const applyEngagement = ([relatedResults, savesResult, followsResult, followedByResult]) => {
      if (currentUser?.uid !== memberUid) return;
      const flattenKind = kind => relatedResults
        .filter(result => result.status === "fulfilled" && result.value.kind === kind)
        .flatMap(result => result.value.snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      builderPostVotes = flattenKind("votes");
      builderPostReposts = flattenKind("reposts");
      if (savesResult.status === "fulfilled") builderPostSaves = savesResult.value.docs.map(d => ({ id: d.id, ...d.data() }));
      if (followsResult.status === "fulfilled" && followedByResult.status === "fulfilled") {
        builderFollows = [...followsResult.value.docs, ...followedByResult.value.docs]
          .map(d => ({ id: d.id, ...d.data() }))
          .filter((row, index, all) => all.findIndex(item => item.id === row.id) === index);
      }
      lastBuilderFeedLoadedAt = Date.now();
      writeBuilderFeedCache();
      renderBuilderFeed();
    };
    // First-page builds are already visible and cached. Do not keep the route
    // in a loading state while secondary counts or follow tables respond.
    let engagementTimer;
    const engagement = await Promise.race([
      engagementPromise,
      new Promise(resolve => { engagementTimer = setTimeout(() => resolve(null), 4200); })
    ]);
    clearTimeout(engagementTimer);
    if (engagement) applyEngagement(engagement);
    else void engagementPromise.then(applyEngagement).catch(error => console.warn("Build engagement refresh was skipped.", error));
  } catch (error) {
    console.error("Builder feed failed to load", error);
    if (list && !list.querySelector(".builder-post-card")) list.innerHTML = `<div class="empty-note">The Builder feed could not load. ${esc(friendlyError(error))} Check the deployed database rules and indexes, then try again.</div>`;
  } finally { feedLoadInProgress = false; }
}
function openBuilderPostComposer() {
  if (!requireAccount()) return;
  const form = $("#builderPostForm");
  form.reset(); form.dataset.editPostId = "";
  $("#builderPostTitle").textContent = "Share what you're building.";
  $("#publishBuilderPostBtn").textContent = "Publish to Builder feed →";
  $("#builderPostMessage").textContent = ""; $("#builderPostImagePreview").hidden = true;
  showModal("builderPostModal");
}
function editBuilderPost(postId) {
  if (!requireAccount()) return;
  const post = builderPosts.find(row => row.id === postId && row.ownerUid === currentUser.uid);
  if (!post) return;
  const form = $("#builderPostForm"); form.reset(); form.dataset.editPostId = postId;
  $("#builderPostName").value = post.title || "";
  $("#builderPostTagline").value = post.tagline || "";
  $("#builderPostBody").value = post.body || "";
  $("#builderPostCategory").value = post.category || "Other";
  $("#builderPostStage").value = post.stage || "In progress";
  $("#builderPostTech").value = (post.techStack || []).join(", ");
  $("#builderPostDemo").value = post.demoUrl || "";
  $("#builderPostRepo").value = post.repositoryUrl || "";
  $("#builderPostDeck").value = post.deckUrl || "";
  $("#builderPostVideo").value = post.videoUrl || "";
  $("#builderPostDocs").value = post.docsUrl || "";
  $("#builderPostOther").value = post.otherUrl || "";
  $("#builderPostImageUrl").value = post.imageUrl || "";
  $("#builderPostLookingForTeam").checked = Boolean(post.lookingForTeam);
  $("#builderPostVisibility").value = post.visibility || "public";
  $("#builderPostTitle").textContent = "Update your project post.";
  $("#publishBuilderPostBtn").textContent = "Save post changes →";
  $("#builderPostMessage").textContent = "";
  if (post.imageUrl) { $("#builderPostImagePreviewImg").src = validUrl(post.imageUrl); $("#builderPostImagePreview").hidden = false; }
  else $("#builderPostImagePreview").hidden = true;
  showModal("builderPostModal");
}
async function uploadBuilderPostImage(file) {
  if (!file) return "";
  const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (!allowed.has(file.type)) throw new Error("Choose a JPG, PNG or WebP project image.");
  if (file.size > 8 * 1024 * 1024) throw new Error("Project images must be 8 MB or smaller.");
  const token = await currentUser.getIdToken();
  const response = await fetch("/api/community-media", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: "create-upload", fileName: file.name, contentType: file.type, size: file.size }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Image upload failed (${response.status}).`);
  const { error } = await supabaseClient.storage.from(payload.bucket).uploadToSignedUrl(payload.path, payload.token, file, { contentType: file.type, upsert: false });
  if (error) throw error;
  return payload.publicUrl || supabaseClient.storage.from(payload.bucket).getPublicUrl(payload.path).data.publicUrl;
}
async function createBuilderPost(event) {
  event.preventDefault(); if (!requireAccount()) return;
  const message = $("#builderPostMessage"); const submit = $("#publishBuilderPostBtn");
  const title = $("#builderPostName").value.trim(); const body = $("#builderPostBody").value.trim();
  if (!title || !body) { message.textContent = "Add a project title and a description before publishing."; return; }
  submit.disabled = true; submit.textContent = "Publishing…"; message.textContent = "Preparing your project post…";
  try {
    const form = $("#builderPostForm");
    const editingId = form.dataset.editPostId || "";
    const existingPost = editingId ? builderPosts.find(row => row.id === editingId && row.ownerUid === currentUser.uid) : null;
    if (editingId && !existingPost) throw new Error("This post is no longer available to edit.");
    const imageFile = $("#builderPostImageFile").files?.[0];
    const imageUrl = imageFile ? await uploadBuilderPostImage(imageFile) : validUrl($("#builderPostImageUrl").value);
    const post = {
      ownerUid: currentUser.uid, authorUid: currentUser.uid,
      ownerName: publicProfile?.displayName || currentUser.displayName || "Builder",
      ownerUsername: publicProfile?.username || "builder", ownerAvatar: profileAvatarUrl(publicProfile, currentUser.photoURL),
      title: title.slice(0, 110), tagline: $("#builderPostTagline").value.trim().slice(0, 180), body: body.slice(0, 5000),
      category: $("#builderPostCategory").value, stage: $("#builderPostStage").value, techStack: listFrom($("#builderPostTech").value),
      demoUrl: validUrl($("#builderPostDemo").value), repositoryUrl: validUrl($("#builderPostRepo").value), deckUrl: validUrl($("#builderPostDeck").value),
      videoUrl: validUrl($("#builderPostVideo").value), docsUrl: validUrl($("#builderPostDocs").value), otherUrl: validUrl($("#builderPostOther").value), imageUrl,
      lookingForTeam: $("#builderPostLookingForTeam").checked, visibility: $("#builderPostVisibility").value,
      commentCount: Number(existingPost?.commentCount || 0), createdAt: existingPost?.createdAt || serverTimestamp(), updatedAt: serverTimestamp()
    };
    if (editingId) {
      await updateDoc(doc(db, "builderPosts", editingId), post);
      builderPosts = builderPosts.map(row => row.id === editingId ? { id: editingId, ...post } : row);
    } else {
      await addDoc(collection(db, "builderPosts"), post);
    }
    hideModal("builderPostModal"); form.reset(); form.dataset.editPostId = ""; $("#builderPostImagePreview").hidden = true;
    $("#builderPostTitle").textContent = "Share what you're building.";
    toast(editingId ? "Your project post was updated." : post.visibility === "public" ? "Your build is live in the Builder feed." : "Your private post was saved.");
    if (editingId) renderBuilderFeed(); else await loadBuilderFeed({ force: true });
    void loadProfileStats();
  } catch (error) { console.error("Publishing builder post failed", error); message.textContent = friendlyError(error); }
  finally { submit.disabled = false; submit.textContent = $("#builderPostForm").dataset.editPostId ? "Save post changes →" : "Publish to Builder feed →"; }
}
async function toggleBuilderPostVote(postId) {
  if (!requireAccount() || pendingBuilderVotes.has(postId)) return;
  const existing = builderPostVotes.find(row => row.postId === postId && row.userUid === currentUser.uid);
  const previousVotes = builderPostVotes.slice();
  pendingBuilderVotes.add(postId);
  if (existing) builderPostVotes = builderPostVotes.filter(row => row.id !== existing.id);
  else builderPostVotes.push({ id: `${postId}_${currentUser.uid}`, ownerUid: currentUser.uid, userUid: currentUser.uid, postId, createdAt: Date.now(), pending: true });
  renderBuilderFeed();
  try {
    if (existing) await deleteDoc(doc(db, "builderPostVotes", existing.id));
    else await setDoc(doc(db, "builderPostVotes", `${postId}_${currentUser.uid}`), { ownerUid: currentUser.uid, userUid: currentUser.uid, postId, createdAt: serverTimestamp() });
    builderPostVotes = builderPostVotes.map(row => row.postId === postId && row.userUid === currentUser.uid ? { ...row, pending: false } : row);
  } catch (error) {
    builderPostVotes = previousVotes;
    toast(friendlyError(error));
  } finally { pendingBuilderVotes.delete(postId); renderBuilderFeed(); }
}
async function loadBuilderPostComments(postId) {
  if (!currentUser || !db || builderCommentsLoaded.has(postId) || builderCommentsLoading.has(postId)) return;
  builderCommentsLoading.add(postId);
  renderBuilderFeed();
  try {
    const snap = await getDocs(query(collection(db, "builderPostComments"), where("postId", "==", postId), limit(100)));
    builderPostComments = builderPostComments.filter(row => row.postId !== postId).concat(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    builderCommentsLoaded.add(postId);
    const cacheKey = `hv-builder-feed-v3:${currentUser.uid}`;
    try { sessionStorage.setItem(cacheKey, JSON.stringify({ savedAt: Date.now(), posts: builderPosts, votes: builderPostVotes, reposts: builderPostReposts, comments: builderPostComments, loadedCommentPostIds: [...builderCommentsLoaded], saves: builderPostSaves, follows: builderFollows })); } catch {}
  } catch (error) { toast(`Comments could not load: ${friendlyError(error)}`); }
  finally { builderCommentsLoading.delete(postId); renderBuilderFeed(); }
}
async function toggleBuilderPostComments(postId) {
  if (openPostCommentIds.has(postId)) openPostCommentIds.delete(postId);
  else { openPostCommentIds.add(postId); void loadBuilderPostComments(postId); }
  renderBuilderFeed();
  if (openPostCommentIds.has(postId)) document.querySelector(`[data-post-comment-form="${CSS.escape(postId)}"] textarea`)?.focus();
}
async function submitBuilderPostComment(event) {
  event.preventDefault(); if (!requireAccount()) return;
  const form = event.currentTarget; const postId = form.dataset.postCommentForm; const input = form.querySelector("textarea"); const body = input.value.trim();
  if (!body) return;
  const draftId = `pending-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
  const optimistic = { id: draftId, ownerUid: currentUser.uid, postId, authorUid: currentUser.uid, authorName: publicProfile?.displayName || currentUser.displayName || "Builder", authorUsername: publicProfile?.username || "builder", body: body.slice(0, 1200), createdAt: Date.now(), pending: true };
  builderPostComments.unshift(optimistic);
  builderCommentsLoaded.add(postId);
  openPostCommentIds.add(postId);
  input.value = "";
  renderBuilderFeed();
  try {
    const ref = await addDoc(collection(db, "builderPostComments"), { ownerUid: currentUser.uid, postId, authorUid: currentUser.uid, authorName: optimistic.authorName, authorUsername: optimistic.authorUsername, body: optimistic.body, createdAt: serverTimestamp() });
    builderPostComments = builderPostComments.map(row => row.id === draftId ? { ...row, id: ref.id, pending: false } : row);
    const post = builderPosts.find(row => row.id === postId);
    if (post) post.commentCount = Math.max(Number(post.commentCount || 0), builderPostComments.filter(row => row.postId === postId).length);
    renderBuilderFeed();
  } catch (error) {
    builderPostComments = builderPostComments.filter(row => row.id !== draftId);
    renderBuilderFeed();
    toast(friendlyError(error));
  }
}
async function deleteBuilderPostComment(id) {
  if (!requireAccount()) return;
  const comment = builderPostComments.find(row => row.id === id); if (!comment || comment.ownerUid !== currentUser.uid) return;
  const previous = builderPostComments.slice();
  builderPostComments = builderPostComments.filter(row => row.id !== id);
  const post = builderPosts.find(row => row.id === comment.postId);
  if (post && post.commentCount != null) post.commentCount = Math.max(0, Number(post.commentCount) - 1);
  renderBuilderFeed();
  try { await deleteDoc(doc(db, "builderPostComments", id)); }
  catch (error) { builderPostComments = previous; if (post) post.commentCount = Math.max(0, Number(post.commentCount || 0) + 1); renderBuilderFeed(); toast(friendlyError(error)); }
}
async function repostBuilderPost(postId) {
  if (!requireAccount()) return;
  const post = builderPosts.find(row => row.id === postId); if (!post || post.visibility !== "public") return;
  const existing = builderPostReposts.find(row => row.postId === postId && row.userUid === currentUser.uid);
  try {
    if (existing) { await deleteDoc(doc(db, "builderReposts", existing.id)); builderPostReposts = builderPostReposts.filter(row => row.id !== existing.id); }
    else { const ref = doc(db, "builderReposts", `${postId}_${currentUser.uid}`); await setDoc(ref, { ownerUid: currentUser.uid, userUid: currentUser.uid, userName: publicProfile?.displayName || currentUser.displayName || "Builder", postId, createdAt: serverTimestamp() }); builderPostReposts.push({ id: ref.id, ownerUid: currentUser.uid, userUid: currentUser.uid, userName: publicProfile?.displayName || currentUser.displayName || "Builder", postId, createdAt: Date.now() }); }
    renderBuilderFeed(); toast(existing ? "Repost removed." : "Reposted to your builder network.");
  } catch (error) { toast(friendlyError(error)); }
}
async function toggleBuilderFollow(targetUid) {
  if (!requireAccount() || !targetUid || targetUid === currentUser.uid) return;
  const existing = builderFollows.find(row => row.followerUid === currentUser.uid && row.followingUid === targetUid);
  try {
    if (existing) { await deleteDoc(doc(db, "builderFollows", existing.id)); builderFollows = builderFollows.filter(row => row.id !== existing.id); }
    else { const ref = doc(db, "builderFollows", `${currentUser.uid}_${targetUid}`); await setDoc(ref, { ownerUid: currentUser.uid, followerUid: currentUser.uid, followingUid: targetUid, createdAt: serverTimestamp() }); builderFollows.push({ id: ref.id, ownerUid: currentUser.uid, followerUid: currentUser.uid, followingUid: targetUid, createdAt: Date.now() }); }
    const following = builderFollows.some(row => row.followerUid === currentUser.uid && row.followingUid === targetUid);
    const button = $("#memberFollowBtn"); if (button && selectedMember?.uid === targetUid) button.textContent = following ? "Following ✓" : "Follow builder";
    toast(existing ? "You unfollowed this builder." : "You are now following this builder.");
  } catch (error) { toast(friendlyError(error)); }
}
async function toggleSaveBuilderPost(postId) {
  if (!requireAccount()) return;
  const existing = builderPostSaves.find(row => row.postId === postId && row.userUid === currentUser.uid);
  try {
    if (existing) { await deleteDoc(doc(db, "builderPostSaves", existing.id)); builderPostSaves = builderPostSaves.filter(row => row.id !== existing.id); }
    else { const ref = doc(db, "builderPostSaves", `${postId}_${currentUser.uid}`); await setDoc(ref, { ownerUid: currentUser.uid, userUid: currentUser.uid, postId, createdAt: serverTimestamp() }); builderPostSaves.push({ id: ref.id, ownerUid: currentUser.uid, userUid: currentUser.uid, postId, createdAt: Date.now() }); }
    renderBuilderFeed();
  } catch (error) { toast(friendlyError(error)); }
}
async function shareBuilderPost(postId) {
  const post = builderPosts.find(row => row.id === postId); if (!post) return;
  const url = validUrl(post.demoUrl || post.repositoryUrl || post.otherUrl) || `${location.origin}/feed`;
  openShareMenu({ type: "project", title: post.title || "HackTheta builder post", description: post.tagline || post.body || "See what builders are shipping on HackTheta.", url, sourceId: postId, visibility: post.visibility || "public" });
}
async function deleteBuilderPost(postId) {
  if (!requireAccount()) return;
  const post = builderPosts.find(row => row.id === postId); if (!post || post.ownerUid !== currentUser.uid) return;
  if (!(await confirmInApp("Delete this post? Its comments, votes and reposts may remain as orphaned records until cleaned up.", "Delete builder post"))) return;
  try { await deleteDoc(doc(db, "builderPosts", postId)); builderPosts = builderPosts.filter(row => row.id !== postId); renderBuilderFeed(); toast("Post deleted."); }
  catch (error) { toast(friendlyError(error)); }
}

async function syncHackathonParticipationCount() {
  if (!currentUser) return;
  const count = hackathonHistory.length;
  try {
    if (privateProfile) await updateDoc(doc(db, "users", currentUser.uid), { hackathonsParticipatedCount: count, "profileData.hackathonsParticipatedCount": count, updatedAt: serverTimestamp() });
    if (publicProfile && publicProfile.profileVisibility !== "private") {
      await updateDoc(doc(db, "publicProfiles", currentUser.uid), { hackathonsParticipatedCount: count, updatedAt: serverTimestamp() });
      publicProfile = { ...publicProfile, hackathonsParticipatedCount: count };
    } else if (publicProfile) publicProfile = { ...publicProfile, hackathonsParticipatedCount: count };
    if (privateProfile) privateProfile = { ...privateProfile, hackathonsParticipatedCount: count, profileData: { ...(privateProfile.profileData || {}), hackathonsParticipatedCount: count } };
    renderMyProfile();
  } catch (error) { console.warn("Could not sync hackathon count to profile", error); }
}
async function loadHackathonHistory() {
  const list = $("#hackathonHistoryList");
  if (!currentUser || !db) { hackathonHistory = []; renderHackathonHistory(); return; }
  if (list) list.innerHTML = '<div class="loading-card">Loading your hackathon journey…</div>';
  try {
    const snapshot = await getDocs(query(collection(db, "hackathonHistory"), where("ownerUid", "==", currentUser.uid), limit(200)));
    hackathonHistory = snapshot.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => Number(b.year || 0)-Number(a.year || 0) || tsMillis(b.createdAt)-tsMillis(a.createdAt));
    renderHackathonHistory();
    const existingCount = Number(publicProfile?.hackathonsParticipatedCount ?? privateProfile?.hackathonsParticipatedCount ?? 0);
    if (existingCount !== hackathonHistory.length) await syncHackathonParticipationCount();
  } catch (error) {
    console.error("Hackathon history failed", error);
    if (list) list.innerHTML = `<div class="empty-note">Could not load participation records. ${esc(friendlyError(error))}</div>`;
  }
}
function renderHackathonHistory() {
  const list = $("#hackathonHistoryList"); const count = $("#hackathonHistorySummary");
  if (count) count.innerHTML = `<b>${hackathonHistory.length}</b><span>hackathons participated</span>`;
  if (!list) return;
  if (!currentUser) { list.innerHTML = '<div class="empty-note">Sign in to manage your hackathon journey.</div>'; return; }
  if (!hackathonHistory.length) { list.innerHTML = '<div class="empty-note">Add your first hackathon to start your builder journey.</div>'; return; }
  list.innerHTML = hackathonHistory.map(item => `<article class="hackathon-history-card"><div class="hackathon-history-top"><span>${esc(String(item.year || "Year not listed"))}</span><b>${item.visibility === "private" ? "PRIVATE DETAILS" : "PUBLIC"}</b></div><h4>${esc(item.eventName || "Hackathon")}</h4><p>${esc([item.organizer,item.role,item.teamName].filter(Boolean).join(" · ") || "Participation recorded")}</p><div class="hackathon-result">${esc(item.outcome || "Participated")}</div>${item.description ? `<p class="hackathon-history-description">${esc(item.description)}</p>` : ""}<div class="builder-post-links">${safeExternalLink(item.projectUrl,"Project / demo")}${safeExternalLink(item.proofUrl,"Proof")}${safeExternalLink(item.certificateUrl,"Certificate")}${safeExternalLink(item.mediaUrl,"Photos / recap")}</div><div class="hackathon-history-actions"><span>${item.visibility === "private" ? "Included in your count · details hidden from others" : "Visible on your public profile"}</span><button type="button" class="text-danger" data-delete-hackathon-history="${esc(item.id)}">Remove</button></div></article>`).join("");
  list.querySelectorAll("[data-delete-hackathon-history]").forEach(button => button.addEventListener("click", () => deleteHackathonHistory(button.dataset.deleteHackathonHistory)));
}
async function saveHackathonHistory(event) {
  event.preventDefault(); if (!requireAccount()) return;
  const message = $("#hackathonHistoryMessage"); const submit = $("#saveHackathonHistoryBtn");
  submit.disabled = true; submit.textContent = "Saving…"; message.textContent = "";
  try {
    const record = {
      ownerUid: currentUser.uid, eventName: $("#historyEventName").value.trim().slice(0,140), organizer: $("#historyOrganizer").value.trim().slice(0,120),
      year: Number($("#historyYear").value), role: $("#historyRole").value.trim().slice(0,80), teamName: $("#historyTeam").value.trim().slice(0,100),
      outcome: $("#historyOutcome").value, description: $("#historyDescription").value.trim().slice(0,1200),
      projectUrl: validUrl($("#historyProjectUrl").value), proofUrl: validUrl($("#historyProofUrl").value), certificateUrl: validUrl($("#historyCertificateUrl").value), mediaUrl: validUrl($("#historyMediaUrl").value),
      visibility: $("#historyVisibility").value, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    };
    await addDoc(collection(db, "hackathonHistory"), record);
    $("#hackathonHistoryForm").reset(); hideModal("hackathonHistoryModal"); await loadHackathonHistory(); void loadProfileStats(); toast("Hackathon participation added to your profile.");
  } catch (error) { message.textContent = friendlyError(error); }
  finally { submit.disabled = false; submit.textContent = "Save participation →"; }
}
async function deleteHackathonHistory(id) {
  if (!requireAccount()) return;
  const record = hackathonHistory.find(item => item.id === id); if (!record || record.ownerUid !== currentUser.uid) return;
  if (!(await confirmInApp("Remove this hackathon record from your profile?", "Remove participation"))) return;
  try { await deleteDoc(doc(db, "hackathonHistory", id)); hackathonHistory = hackathonHistory.filter(item => item.id !== id); renderHackathonHistory(); await syncHackathonParticipationCount(); }
  catch (error) { toast(friendlyError(error)); }
}

function updateAiAccessUI() {
  const signedIn = Boolean(currentUser?.uid && db);
  const gate = $("#aiLoginGate");
  const form = $("#aiForm");
  const messages = $("#aiMessages");
  if (gate) gate.hidden = signedIn;
  const clearHistoryButton = $("#aiClearHistoryBtn");
  if (clearHistoryButton) clearHistoryButton.hidden = !signedIn;
  const launcher = $("#aiLaunchBtn");
  if (launcher) launcher.hidden = !signedIn;
  if (form) form.hidden = !signedIn;
  if (messages) messages.hidden = !signedIn;
  $("#aiNewChatBtn").disabled = !signedIn;
  if (!signedIn) {
    $("#aiHistoryList").innerHTML = '<p class="ai-history-empty">Sign in to keep your conversations.</p>';
    $("#aiActionReview").hidden = true;
  }
}

function setAiMode(mode) {
  const nextMode = mode === "wish" ? "wish" : "chat";
  if (aiMode !== nextMode && activeAiConversationMode !== nextMode) {
    // Do not carry a chatbot transcript into AI Wish (or vice versa).
    activeAiConversationId = null;
    activeAiConversationMode = nextMode;
    currentAiMessages = [];
    pendingAiActions = [];
  }
  aiMode = nextMode;
  const aiBrand = document.querySelector(".ai-brand-lockup b");
  if (aiBrand) aiBrand.textContent = aiMode === "wish" ? "AI Wish · Website actions" : "HackTheta AI · Help chatbot";
  $("#aiPanel").setAttribute("aria-label", aiMode === "wish" ? "AI Wish workspace" : "HackTheta AI assistant");
  $("#aiInput").placeholder = aiMode === "wish" ? "Describe the work you want done in HackTheta…" : "Ask a question about HackTheta or anything else…";
  $("#aiComposerHint").textContent = aiMode === "wish" ? "Describe the task · review the plan · approve changes" : "Ask freely · Enter to send · Shift + Enter for a new line";
  $("#aiModeIntro").innerHTML = aiMode === "wish"
    ? "<b>What would you like me to change or do?</b><span>Tell me the outcome you want. I’ll ask follow-up questions when needed, prepare a plan, and wait for your approval before changing account data.</span>"
    : "<b>Ask me anything.</b><span>Get explanations, troubleshooting, coding help and clear guidance about using HackTheta. I do not make account changes in this chat.</span>";
  pendingAiActions = [];
  renderAiMessages();
  renderAiActionReview();
}

function formatAiContent(content) {
  const lines = esc(String(content || "")).replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  let listType = null;
  let codeLines = null;
  const closeList = () => { if (listType) { output.push(`</${listType}>`); listType = null; } };
  const inline = value => value
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      closeList();
      if (codeLines) {
        output.push(`<pre><code>${codeLines.join("\n")}</code></pre>`);
        codeLines = null;
      } else codeLines = [];
      continue;
    }
    if (codeLines) { codeLines.push(line); continue; }
    if (!line.trim()) { closeList(); continue; }
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    const bullet = line.match(/^\s*[-*•]\s+(.+)$/);
    const ordered = line.match(/^\s*(\d{1,2})[.)]\s+(.+)$/);
    const quote = line.match(/^\s*&gt;\s?(.+)$/);
    if (heading) { closeList(); output.push(`<h4>${inline(heading[1])}</h4>`); }
    else if (bullet || ordered) {
      const type = ordered ? "ol" : "ul";
      if (listType !== type) { closeList(); output.push(`<${type}>`); listType = type; }
      output.push(`<li>${inline((bullet || ordered)[ordered ? 2 : 1])}</li>`);
    } else if (quote) { closeList(); output.push(`<blockquote>${inline(quote[1])}</blockquote>`); }
    else { closeList(); output.push(`<p>${inline(line)}</p>`); }
  }
  if (codeLines) output.push(`<pre><code>${codeLines.join("\n")}</code></pre>`);
  closeList();
  return output.join("");
}

function renderAiMessages() {
  const box = $("#aiMessages");
  if (!box) return;
  const messages = currentAiMessages.length ? currentAiMessages : [{ role: "assistant", content: aiMode === "wish"
    ? "Tell me what you want to accomplish in HackTheta. I’ll analyse the request, prepare a clear action plan and wait for your approval before applying changes."
    : "Hi! I’m your HackTheta assistant. I can explain the platform, help you discover opportunities and guide you through your workspace." }];
  const rendered = messages.map(message => {
    const isUser = message.role === "user";
    const stamp = message.createdAt ? tsMillis(message.createdAt) : 0;
    const time = stamp ? new Date(stamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    const contentHtml = isUser ? esc(message.content || "") : formatAiContent(message.content || "");
    return `<div class="ai-message ${isUser ? "ai-message-user" : "ai-message-agent"}"><span class="ai-message-avatar" aria-hidden="true">${isUser ? "You" : "✦"}</span><div class="ai-message-body"><div class="ai-message-bubble">${contentHtml}</div>${time ? `<time class="ai-message-time">${esc(time)}</time>` : ""}</div></div>`;
  }).join("");
  const pendingUser = pendingAiUserMessage ? `<div class="ai-message ai-message-user ai-message-pending"><span class="ai-message-avatar" aria-hidden="true">You</span><div class="ai-message-body"><div class="ai-message-bubble">${esc(pendingAiUserMessage)}</div><time class="ai-message-time">Sending…</time></div></div>` : "";
  const thinking = isAiSending ? `<div class="ai-message ai-message-agent ai-thinking" role="status" aria-live="polite"><span class="ai-message-avatar" aria-hidden="true">✦</span><div class="ai-message-body"><div class="ai-message-bubble"><b>${aiMode === "wish" ? "AI Wish is thinking" : "HackTheta AI is thinking"}</b><span class="ai-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><small>${aiMode === "wish" ? "Reviewing your request and preparing a safe action plan…" : "Preparing a helpful response…"}</small></div></div></div>` : "";
  box.innerHTML = rendered + pendingUser + thinking;
  box.setAttribute("aria-busy", String(isAiSending));
  box.scrollTop = box.scrollHeight;
}

function renderAiHistoryRows(rows) {
  const list = $("#aiHistoryList");
  if (!rows.length) {
    list.innerHTML = '<p class="ai-history-empty">Your conversations will appear here. Start a new chat whenever you need one.</p>';
    return;
  }
  list.innerHTML = rows.map(item => {
    const stamp = tsMillis(item.updatedAt || item.createdAt);
    const dateLabel = stamp ? new Date(stamp).toLocaleDateString([], { month: "short", day: "numeric" }) : "Saved chat";
    const modeLabel = item.mode === "wish" ? "AI Wish" : "AI Chat";
    return `<div class="ai-history-entry ${item.id === activeAiConversationId ? "active" : ""}">
      <button type="button" class="ai-history-item ${item.id === activeAiConversationId ? "active" : ""}" data-ai-conversation="${esc(item.id)}">
        <span class="ai-history-item-top"><b>${esc(item.title || "New conversation")}</b><time>${esc(dateLabel)}</time></span>
        <small><i>${modeLabel}</i><span>${esc(item.preview || "Start this conversation")}</span></small>
      </button>
      <button type="button" class="ai-history-delete" data-delete-ai-conversation="${esc(item.id)}" aria-label="Delete ${esc(item.title || "conversation")}" title="Delete conversation">×</button>
    </div>`;
  }).join("");
  list.querySelectorAll("[data-ai-conversation]").forEach(button => button.addEventListener("click", () => openAiConversation(button.dataset.aiConversation)));
  list.querySelectorAll("[data-delete-ai-conversation]").forEach(button => button.addEventListener("click", () => deleteAiConversation(button.dataset.deleteAiConversation)));
}

function setAiHistoryOpen(open) {
  const drawer = $("#aiHistoryDrawer");
  const button = $("#aiHistoryToggle");
  if (!drawer || !button) return;
  drawer.hidden = !open;
  button.setAttribute("aria-expanded", String(Boolean(open)));
  button.setAttribute("aria-label", open ? "Hide conversation history" : "Show conversation history");
  button.title = open ? "Hide conversation history" : "Show conversation history";
  if (open) void loadAiHistory();
}

async function loadAiHistory() {
  updateAiAccessUI();
  const list = $("#aiHistoryList");
  if (!currentUser || !db || $("#aiHistoryDrawer")?.hidden) return;
  list.innerHTML = '<p class="ai-history-empty">Loading your history…</p>';
  try {
    const snapshot = await getDocs(query(
      collection(db, "aiConversations"),
      where("ownerUid", "==", currentUser.uid),
      orderBy("updatedAt", "desc"),
      limit(30)
    ));
    const rows = snapshot.docs.map(item => ({ id: item.id, ...item.data() })).filter(item => (item.mode === "wish" ? "wish" : "chat") === aiMode);
    renderAiHistoryRows(rows);
  } catch (error) {
    console.warn("Ordered AI history query failed; retrying without the composite sort index.", error);
    try {
      const fallback = await getDocs(query(collection(db, "aiConversations"), where("ownerUid", "==", currentUser.uid), limit(30)));
      const rows = fallback.docs.map(item => ({ id: item.id, ...item.data() })).filter(item => (item.mode === "wish" ? "wish" : "chat") === aiMode).sort((a,b) => {
        const stamp = value => value?.toMillis ? value.toMillis() : (value instanceof Date ? value.getTime() : Number(value) || 0);
        return stamp(b.updatedAt) - stamp(a.updatedAt);
      });
      renderAiHistoryRows(rows);
    } catch (fallbackError) {
      console.warn("AI history fallback failed", fallbackError);
      list.innerHTML = `<p class="ai-history-empty">History is unavailable right now. ${esc(friendlyError(fallbackError))}</p>`;
    }
  }
}

async function deleteAiConversationData(conversationId) {
  const conversationRef = doc(db, "aiConversations", conversationId);
  const parent = await getDoc(conversationRef);
  if (!parent.exists() || parent.data().ownerUid !== currentUser?.uid) throw new Error("This conversation is not owned by your account.");
  const messagesRef = collection(db, "aiConversations", conversationId, "messages");
  let cursor = null;
  while (true) {
    const pageQuery = cursor
      ? query(messagesRef, orderBy("createdAt", "asc"), startAfter(cursor), limit(400))
      : query(messagesRef, orderBy("createdAt", "asc"), limit(400));
    const page = await getDocs(pageQuery);
    if (page.empty) break;
    const batch = writeBatch(db);
    page.docs.forEach(message => batch.delete(message.ref));
    await batch.commit();
    cursor = page.docs[page.docs.length - 1];
    if (page.size < 400) break;
  }
  await deleteDoc(conversationRef);
}

async function deleteAiConversation(conversationId) {
  if (!requireAccount()) return;
  const approved = await confirmInApp("Delete this AI conversation and all its messages? This cannot be undone.", "Delete AI history");
  if (!approved) return;
  try {
    await deleteAiConversationData(conversationId);
    if (activeAiConversationId === conversationId) {
      activeAiConversationId = null;
      activeAiConversationMode = aiMode;
      currentAiMessages = [];
      pendingAiActions = [];
      renderAiMessages();
      renderAiActionReview();
    }
    await loadAiHistory();
    toast("AI conversation deleted.");
  } catch (error) {
    console.error("AI conversation deletion failed", error);
    toast(`Could not delete AI history: ${friendlyError(error)}`);
  }
}

async function clearAiHistoryForMode() {
  if (!requireAccount()) return;
  const label = aiMode === "wish" ? "AI Wish" : "AI Chatbot";
  const approved = await confirmInApp(`Permanently delete all ${label} conversations and their messages from your account? This does not delete your normal website messages.`, `Clear ${label} history`);
  if (!approved) return;
  const button = $("#aiClearHistoryBtn");
  if (button) { button.disabled = true; button.textContent = "Deleting…"; }
  let cursor = null;
  let deleted = 0;
  try {
    while (true) {
      const pageQuery = cursor
        ? query(collection(db, "aiConversations"), where("ownerUid", "==", currentUser.uid), startAfter(cursor), limit(350))
        : query(collection(db, "aiConversations"), where("ownerUid", "==", currentUser.uid), limit(350));
      const page = await getDocs(pageQuery);
      if (page.empty) break;
      const selected = page.docs.filter(item => (item.data().mode === "wish" ? "wish" : "chat") === aiMode);
      for (const item of selected) {
        await deleteAiConversationData(item.id);
        deleted++;
      }
      cursor = page.docs[page.docs.length - 1];
      if (page.size < 350) break;
    }
    activeAiConversationId = null;
    activeAiConversationMode = aiMode;
    currentAiMessages = [];
    pendingAiActions = [];
    renderAiMessages();
    renderAiActionReview();
    await loadAiHistory();
    toast(`${deleted} ${label} conversation${deleted === 1 ? "" : "s"} deleted.`);
  } catch (error) {
    console.error("AI history clear failed", error);
    toast(`Could not clear history: ${friendlyError(error)}`);
    await loadAiHistory();
  } finally {
    if (button) { button.disabled = false; button.textContent = "Clear history"; }
  }
}

async function startAiConversation(mode = aiMode) {
  if (!requireAccount()) return null;
  try {
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
    const sessionUser = sessionData?.session?.user;

    if (sessionError || !sessionUser?.id) {
      throw new Error("Your sign-in session has expired. Please sign in again.");
    }

    const conversationRef = doc(collection(db, "aiConversations"));
    await setDoc(conversationRef, {
      ownerUid: sessionUser.id,
      title: mode === "wish" ? "New AI Wish" : "New website help chat",
      preview: "",
      mode,
      agentSessionId: "",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    activeAiConversationId = conversationRef.id;
    activeAiConversationMode = mode;
    currentAiMessages = [];
    pendingAiActions = [];
    renderAiMessages();
    renderAiActionReview();
    void loadAiHistory();
    return conversationRef.id;
  } catch (error) {
    toast(`Could not start AI conversation: ${friendlyError(error)}`);
    return null;
  }
}

async function openAiConversation(conversationId) {
  if (!requireAccount()) return;
  setAiHistoryOpen(false);
  try {
    const parent = await getDoc(doc(db, "aiConversations", conversationId));
    if (!parent.exists() || parent.data().ownerUid !== currentUser.uid) throw new Error("This conversation is not available to your account.");
    const data = parent.data();
    activeAiConversationId = conversationId;
    activeAiConversationMode = data.mode === "wish" ? "wish" : "chat";
    setAiMode(activeAiConversationMode);
    const snapshot = await getDocs(query(collection(db, "aiConversations", conversationId, "messages"), orderBy("createdAt", "asc"), limit(150)));
    currentAiMessages = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    pendingAiActions = [];
    renderAiMessages();
    renderAiActionReview();
    await loadAiHistory();
  } catch (error) {
    toast(`Could not open conversation: ${friendlyError(error)}`);
  }
}

async function persistAiMessage(role, content) {
  if (!activeAiConversationId || !currentUser || !db) return;
  const messageRef = doc(collection(db, "aiConversations", activeAiConversationId, "messages"));
  await setDoc(messageRef, { role, content: String(content || "").slice(0, 12000), createdAt: serverTimestamp() });
  currentAiMessages.push({ id: messageRef.id, role, content: String(content || "").slice(0, 12000), createdAt: Date.now() });
  renderAiMessages();
}

function validateAiActions(actions) {
  if (!Array.isArray(actions)) return [];

  const pages = new Set([
    "home","opportunities","feed","saved","people","messages",
    "aiwish","profile","notifications","settings"
  ]);

  const categories = new Set([
    "hackathon","case-competition","coding-event","bootcamp",
    "course","certification","internship","scholarship",
    "fellowship","grant","research","competition",
    "volunteering","other"
  ]);

  const eventIds = new Set(events.map(e => String(e.id)));
  const conversationMap = new Map(
    currentConversations.map(c => [String(c.id), c])
  );
  const messageMap = new Map(
    currentMessages.map(m => [String(m.id), m])
  );
  const builders = new Set([
    ...aiAvailableBuilderUids.map(String),
    ...aiAvailableBuilders.map(p => String(p.uid))
  ]);

  return actions.slice(0, 8).map(action => {
    if (!action || typeof action !== 'object') return null;

    const type = String(action.type || '').trim();

    if (type === 'navigate' && pages.has(action.page))
      return { type, page: action.page };

    if (type === 'search_opportunities')
      return {
        type,
        query: String(action.query || '').slice(0, 100),
        skill: String(action.skill || '').slice(0, 60),
        category: categories.has(action.category) ? action.category : 'all',
        country: String(action.country || '').slice(0, 60)
      };

    if ((type === 'open_opportunity' || type === 'save_opportunity') &&
        eventIds.has(String(action.eventId || '')))
      return { type, eventId: String(action.eventId) };

    if (type === 'search_builders')
      return { type, query: String(action.query || '').trim().slice(0, 100) };

    if (type === 'start_direct_conversation') {
      const uid = String(action.uid || action.userUid || '');
      if (!uid || uid === currentUser?.uid || !builders.has(uid)) return null;
      return { type, uid };
    }

    if (type === 'create_group') {
      const name = String(action.groupName || '').trim();
      if (!name || !Array.isArray(action.memberUids)) return null;
      const memberUids = [...new Set(action.memberUids.map(String))]
        .filter(uid => uid && uid !== currentUser?.uid && builders.has(uid))
        .slice(0, 10);
      if (!memberUids.length) return null;
      return {
        type,
        groupName: name.slice(0, 60),
        memberUids,
        groupDescription: String(action.groupDescription || '').trim().slice(0, 300)
      };
    }

    if (type === 'add_group_member') {
      const conversationId = String(action.conversationId || '');
      const uid = String(action.uid || action.userUid || '');
      const c = conversationMap.get(conversationId);
      if (!c?.isGroup || !uid || !builders.has(uid)) return null;
      const manager = c.createdBy === currentUser?.uid ||
        (c.admins || []).includes(currentUser?.uid);
      if (!manager || (c.participants || []).includes(uid)) return null;
      return { type, conversationId, uid };
    }

    if (type === 'remove_group_member') {
      const conversationId = String(action.conversationId || '');
      const uid = String(action.uid || action.userUid || '');
      const c = conversationMap.get(conversationId);
      if (!c?.isGroup || !uid || uid === c.createdBy) return null;
      const manager = c.createdBy === currentUser?.uid ||
        (c.admins || []).includes(currentUser?.uid);
      if (!manager || !(c.participants || []).includes(uid)) return null;
      return { type, conversationId, uid };
    }

    if (type === 'update_group') {
      const conversationId = String(action.conversationId || '');
      const c = conversationMap.get(conversationId);
      if (!c?.isGroup) return null;
      const manager = c.createdBy === currentUser?.uid ||
        (c.admins || []).includes(currentUser?.uid);
      if (!manager) return null;

      const result = { type, conversationId };
      if (typeof action.groupName === 'string') {
        const name = action.groupName.trim();
        if (!name || name.length > 60) return null;
        result.groupName = name;
      }
      if (typeof action.groupDescription === 'string')
        result.groupDescription = action.groupDescription.trim().slice(0, 300);
      if (typeof action.groupPhotoUrl === 'string')
        result.groupPhotoUrl = validUrl(action.groupPhotoUrl.trim());
      if (Object.keys(result).length === 2) return null;
      return result;
    }

    if (type === 'toggle_group_admin') {
      const conversationId = String(action.conversationId || '');
      const uid = String(action.uid || action.userUid || '');
      const c = conversationMap.get(conversationId);
      if (!c?.isGroup || c.createdBy !== currentUser?.uid) return null;
      if (!uid || uid === c.createdBy || !(c.participants || []).includes(uid)) return null;
      return { type, conversationId, uid, makeAdmin: Boolean(action.makeAdmin) };
    }

    if (type === 'delete_group') {
      const conversationId = String(action.conversationId || '');
      const reason = String(action.reason || '').trim();
      const c = conversationMap.get(conversationId);
      if (!c?.isGroup || c.createdBy !== currentUser?.uid) return null;
      if (reason.length < 8 || reason.length > 300) return null;
      return { type, conversationId, reason };
    }

    if (type === 'send_message') {
      const conversationId = String(action.conversationId || '');
      const text = String(action.text || '').trim();
      const c = conversationMap.get(conversationId);
      if (!c || c.deleted || !(c.participants || []).includes(currentUser?.uid)) return null;
      if (!text || text.length > 2000) return null;
      return { type, conversationId, text };
    }

    if (type === 'edit_message') {
      const messageId = String(action.messageId || '');
      const text = String(action.text || '').trim();
      const m = messageMap.get(messageId);
      const created = m ? tsMillis(m.createdAt) : 0;
      if (!m || m.authorUid !== currentUser?.uid || !text || text.length > 2000) return null;
      if (!created || Date.now() - created > 15 * 60 * 1000) return null;
      return { type, messageId, text };
    }

    if (type === 'delete_message') {
      const messageId = String(action.messageId || '');
      const m = messageMap.get(messageId);
      if (!m) return null;
      const c = conversationMap.get(String(m.conversationId || activeConversationId));
      const admin = Boolean(c?.isGroup &&
        (c.createdBy === currentUser?.uid || (c.admins || []).includes(currentUser?.uid)));
      const created = tsMillis(m.createdAt);
      if (!created || Date.now() - created > 60 * 60 * 1000) return null;
      if (m.authorUid !== currentUser?.uid && !admin) return null;
      const conversationId = String(m.conversationId || activeConversationId || '');
      if (!c || !conversationId || !(c.participants || []).includes(currentUser?.uid)) return null;
      const scope = action.scope === 'everyone' ? 'everyone' : 'self';
      return { type, conversationId, messageId, scope, forEveryone: scope === 'everyone' };
    }

    if (type === 'react_message') {
      const messageId = String(action.messageId || '');
      const emoji = String(action.emoji || '').trim();
      const m = messageMap.get(messageId);
      const conversationId = String(m?.conversationId || activeConversationId || '');
      const c = conversationMap.get(conversationId);
      if (!m || !c || !(c.participants || []).includes(currentUser?.uid) || !emoji || emoji.length > 16) return null;
      return { type, conversationId, messageId, emoji };
    }

    if (type === 'forward_message') {
      const messageId = String(action.messageId || '');
      const targetConversationId = String(action.targetConversationId || '');
      const m = messageMap.get(messageId);
      const c = conversationMap.get(targetConversationId);
      const conversationId = String(m?.conversationId || activeConversationId || '');
      const sourceConversation = conversationMap.get(conversationId);
      if (!m || !sourceConversation || !c || m.deleted || m.attachment) return null;
      if (!(sourceConversation.participants || []).includes(currentUser?.uid) ||
          !(c.participants || []).includes(currentUser?.uid)) return null;
      return { type, conversationId, messageId, targetConversationId };
    }

    if (type === 'hide_conversation' || type === 'clear_conversation') {
      const conversationId = String(action.conversationId || '');
      const c = conversationMap.get(conversationId);
      if (!c || !(c.participants || []).includes(currentUser?.uid)) return null;
      return { type, conversationId };
    }

    if (type === 'update_profile') {
      const result = { type };
      if (typeof action.displayName === 'string' && action.displayName.trim())
        result.displayName = action.displayName.trim().slice(0, 80);
      if (typeof action.bio === 'string')
        result.bio = action.bio.trim().slice(0, 500);
      return Object.keys(result).length > 1 ? result : null;
    }

    if (type === 'create_project') {
      const title = String(action.title || '').trim();
      const description = String(action.description || '').trim();
      if (!title || !description) return null;
      return {
        type,
        title: title.slice(0, 100),
        description: description.slice(0, 600),
        techStack: Array.isArray(action.techStack) ?
          action.techStack.map(v => String(v).slice(0, 40)).slice(0, 12) : [],
        visibility: action.visibility === 'public' ? 'public' : 'private'
      };
    }

    if (type === 'delete_project') {
      const projectId = String(action.projectId || '').trim();
      return projectId ? { type, projectId } : null;
    }

    if (type === 'update_settings') {
      const result = {};
      if (['dark','light'].includes(action.theme)) result.theme = action.theme;
      if (['full','reduced'].includes(action.motion)) result.motion = action.motion;
      if (['normal','large','larger'].includes(action.textSize)) result.textSize = action.textSize;
      return Object.keys(result).length ? { type, ...result } : null;
    }

    return null;
  }).filter(Boolean);
}

function aiActionLabel(action) {
  if (action.type === 'navigate') return 'Open the ' + action.page + ' section';
  if (action.type === 'search_opportunities') return 'Search opportunities' + (action.query ? ' for “' + action.query + '”' : '');
  if (action.type === 'open_opportunity') return 'Open selected opportunity';
  if (action.type === 'save_opportunity') return 'Save selected opportunity';
  if (action.type === 'search_builders') return 'Search community for “' + action.query + '”';
  if (action.type === 'start_direct_conversation') return 'Start a direct conversation with the selected builder';
  if (action.type === 'create_group') return 'Create group “' + action.groupName + '” with ' + action.memberUids.length + ' builders';
  if (action.type === 'add_group_member') return 'Add selected builder to the group';
  if (action.type === 'remove_group_member') return 'Remove selected member from the group';
  if (action.type === 'update_group') return 'Update group details';
  if (action.type === 'toggle_group_admin') return action.makeAdmin ? 'Promote member to group admin' : 'Remove group admin role';
  if (action.type === 'delete_group') return 'Delete selected group';
  if (action.type === 'send_message') return 'Send message: “' + action.text.slice(0, 90) + '”';
  if (action.type === 'edit_message') return 'Edit selected message';
  if (action.type === 'delete_message') return action.scope === 'everyone' ? 'Delete message for everyone' : 'Remove message from your view';
  if (action.type === 'react_message') return 'React to selected message with ' + action.emoji;
  if (action.type === 'forward_message') return 'Forward selected message to another conversation';
  if (action.type === 'hide_conversation') return 'Hide selected conversation';
  if (action.type === 'clear_conversation') return 'Clear selected conversation from your view';
  if (action.type === 'update_profile') return 'Update your profile';
  if (action.type === 'create_project') return 'Create ' + action.visibility + ' project: ' + action.title;
  if (action.type === 'delete_project') return 'Delete your project';
  if (action.type === 'update_settings') return 'Update interface settings';
  return 'Apply website action';
}

function renderAiActionReview() {
  const panel = $("#aiActionReview");
  if (!panel) return;
  if (!pendingAiActions.length || !currentUser) { panel.hidden = true; panel.innerHTML = ""; return; }
  panel.hidden = false;
  panel.innerHTML = `<b>Ready for your review · ${pendingAiActions.length} action${pendingAiActions.length === 1 ? "" : "s"}</b><ul>${pendingAiActions.map(action => `<li>${esc(aiActionLabel(action))}</li>`).join("")}</ul><button type="button" class="btn btn-primary" id="aiApplyActionsBtn">Apply these actions →</button><small>Nothing changes until you press Apply. Project records are created as private unless you explicitly asked for public visibility.</small>`;
  $("#aiApplyActionsBtn").onclick = applyAiActions;
}

async function sendAiMessage(event) {
  event.preventDefault();
  // Re-check the persisted Supabase session at the chatbot boundary. This
  // prevents a stale in-memory auth value from showing the signed-out gate.
  try {
    const refreshedUser = await getCurrentUser();
    currentUser = refreshedUser || null;
    updateAiAccessUI();
  } catch (error) {
    currentUser = null;
    updateAiAccessUI();
    console.warn("Could not refresh the AI session", error);
  }
  if (!requireAccount() || isAiSending) return;

  const input = $("#aiInput");
  const message = input.value.trim();
  if (!message) return;
  if (message.length > 4000) {
    toast("Keep each AI request under 4,000 characters.");
    return;
  }

  isAiSending = true;
  pendingAiUserMessage = message;
  $("#aiSendBtn").disabled = true;
  $("#aiSendBtn").setAttribute("aria-label", "AI is thinking");
  $("#aiSendBtn").textContent = "…";
  input.value = "";
  pendingAiActions = [];
  renderAiMessages();
  renderAiActionReview();

  let timeoutId = null;
  try {
    if (!activeAiConversationId || activeAiConversationMode !== aiMode) {
      const created = await startAiConversation(aiMode);
      if (!created) throw new Error("Could not start a new AI conversation. Please try again.");
    }

    await persistAiMessage("user", message);
    pendingAiUserMessage = "";
    renderAiMessages();

    const conversationRef = doc(db, "aiConversations", activeAiConversationId);
    await updateDoc(conversationRef, {
      title: currentAiMessages.filter(item => item.role === "user").length <= 1
        ? message.slice(0, 48)
        : (aiMode === "wish" ? "AI Wish · " : "Help · ") + message.slice(0, 34),
      preview: message.slice(0, 120),
      mode: aiMode,
      updatedAt: serverTimestamp()
    });

    const token = await currentUser.getIdToken();
    const controller = new AbortController();
    timeoutId = window.setTimeout(() => controller.abort(), 240000);
    // The server already loads a bounded public builder context for AI Wish.
    // Return its IDs with the answer so we avoid a second full-directory query in the browser.
    const response = await fetch("/api/agent37/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token
      },
      body: JSON.stringify({
        conversationId: activeAiConversationId,
        mode: aiMode,
        message,
        page: currentRouteName(),
        activeConversationId: activeConversationId || ""
      }),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "AI service returned " + response.status + ".");
    if (aiMode === "wish") {
      aiAvailableBuilderUids = Array.isArray(data.builderUids) ? [...new Set(data.builderUids.map(String))] : [];
      aiAvailableBuilders = aiAvailableBuilders.filter(profile => aiAvailableBuilderUids.includes(String(profile.uid)));
    }

    const reply = String(data.reply || "I could not prepare a response. Please try again.").slice(0, 12000);
    await persistAiMessage("assistant", reply);

    if (aiMode === "wish") {
      pendingAiActions = validateAiActions(data.actions);
      renderAiActionReview();
    }

    await updateDoc(conversationRef, {
      preview: reply.slice(0, 120),
      updatedAt: serverTimestamp()
    });
    // Refresh the sidebar without making the user wait for another history query.
    void loadAiHistory();
  } catch (error) {
    console.error("Agent37 assistant request failed", error);
    const messageText = error?.name === "AbortError"
      ? "The AI service is taking longer than expected. Please try again in a moment."
      : "I could not complete that request. " + (error?.message || "The AI service failed.");
    await persistAiMessage("assistant", messageText).catch(() => {});
    if (!activeAiConversationId) input.value = message;
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
    pendingAiUserMessage = "";
    isAiSending = false;
    $("#aiSendBtn").disabled = false;
    $("#aiSendBtn").textContent = "↑";
    $("#aiSendBtn").setAttribute("aria-label", "Send message");
    renderAiMessages();
    if (!input.disabled && !$("#aiForm").hidden) input.focus();
  }
}
async function loadAiBuilderProfiles(uids) {
  const allowed = new Set(aiAvailableBuilderUids.map(String));
  const requested = [...new Set((uids || []).map(String))].filter(uid => allowed.has(uid));
  const cached = new Map(aiAvailableBuilders.map(profile => [String(profile.uid), profile]));
  const profiles = await Promise.all(requested.map(async uid => {
    if (cached.has(uid)) return cached.get(uid);
    const snapshot = await getDoc(doc(db, "publicProfiles", uid));
    if (!snapshot.exists()) return null;
    const profile = snapshot.data() || {};
    // Only use profiles that the server included in its public builder context.
    if (profile.profileVisibility !== "public") return null;
    return { ...profile, uid };
  }));
  const resolved = profiles.filter(Boolean);
  const merged = new Map(aiAvailableBuilders.map(profile => [String(profile.uid), profile]));
  resolved.forEach(profile => merged.set(String(profile.uid), profile));
  aiAvailableBuilders = [...merged.values()];
  return requested.map(uid => resolved.find(profile => String(profile.uid) === uid) || cached.get(uid)).filter(Boolean);
}

async function applyAiActions() {
  if (!requireAccount() || !pendingAiActions.length) return;
  const actions = pendingAiActions.slice();
  const summary = actions.map(aiActionLabel).join("\n• ");
  if (!(await confirmInApp(`Apply these ${actions.length} HackTheta action${actions.length === 1 ? "" : "s"}?\n\n• ${summary}\n\nReview the details before continuing.`, "Review AI Wish actions"))) return;

  const completed = [];
  const failed = [];

  const fail = (action, error) => {
    failed.push(`${aiActionLabel(action)} — ${friendlyError(error)}`);
  };

  try {
    for (const action of actions) {
      try {
        if (action.type === "navigate") {
          navigateToRoute(action.page);
          completed.push(`Opened ${action.page}`);

        } else if (action.type === "search_opportunities") {
          $("#eventSearch").value = action.query || "";
          $("#eventSkill").value = action.skill || "";
          $("#eventCategory").value = action.category || "";
          if (action.country) {
            const option = [...$("#eventCountry").options].find(item => item.value.toLowerCase() === String(action.country).toLowerCase());
            if (option) $("#eventCountry").value = option.value;
          }
          allEventsVisible = 24;
          renderEvents();
          navigateToRoute("opportunities");
          completed.push("Applied opportunity search filters");

        } else if (action.type === "open_opportunity") {
          navigateToRoute("opportunities");
          await viewEvent(action.eventId);
          completed.push("Opened opportunity details");

        } else if (action.type === "save_opportunity") {
          if (!savedIds.has(action.eventId)) {
            const saved = await saveEvent(action.eventId);
            if (!saved) throw new Error("HackTheta could not save that opportunity.");
            completed.push("Saved an opportunity to your shortlist");
          } else {
            completed.push("Opportunity was already in your shortlist");
          }

        } else if (action.type === "search_builders") {
          const searchQuery = String(action.query || "").trim().toLowerCase().replace(/^@/, "");
          $("#peopleSearch").value = action.query || "";
          navigateToRoute("people");

          if (!db) throw new Error("Community search is unavailable until Supabase is configured.");

          $("#peopleResultCount").textContent = "Searching public builder profiles…";

          const profiles = await searchPublicProfiles(searchQuery, 200);
          people = (profiles || []).filter(p => p.uid !== currentUser?.uid);

          if (searchQuery) {
            const q = searchQuery;
            people = people.filter(p => {
              const haystack = [
                p.displayName,
                p.username,
                p.college,
                p.collegeShort,
                p.course,
                p.publicEmail,
                ...(p.skills || []),
                ...(p.interests || [])
              ].filter(Boolean).join(" ").toLowerCase();
              return haystack.includes(q);
            });
          }

          renderPeople();
          $("#peopleResultCount").textContent = `${people.length} builder${people.length === 1 ? "" : "s"} found`;
          completed.push(`Found ${people.length} builder${people.length === 1 ? "" : "s"} in the community`);

        } else if (action.type === "start_direct_conversation") {
          const [profile] = await loadAiBuilderProfiles([action.uid]);
          if (!profile) throw new Error("That builder is no longer available in the public directory.");
          await startDirectConversation(profile);
          completed.push(`Started a conversation with ${profile.displayName || "the builder"}`);

        } else if (action.type === "create_group") {
          const selected = await loadAiBuilderProfiles(action.memberUids || []);
          if (selected.length !== (action.memberUids || []).length) {
            throw new Error("One or more selected builders are no longer available.");
          }
          await createGroupWithMembers(action.groupName, selected, action.groupDescription || "", action.groupPhotoUrl || "");
          completed.push(`Created group “${action.groupName}”`);

        } else if (action.type === "add_group_member") {
          if (!activeConversation?.isGroup || activeConversation.id !== action.conversationId) {
            throw new Error("Open the target group before adding a member.");
          }
          await addGroupMember(action.uid);
          completed.push("Added a member to the group");

        } else if (action.type === "remove_group_member") {
          if (!activeConversation?.isGroup || activeConversation.id !== action.conversationId) {
            throw new Error("Open the target group before removing a member.");
          }
          const c = activeConversation;
          if (c.createdBy !== currentUser.uid && !(c.admins || []).includes(currentUser.uid)) {
            throw new Error("You do not have permission to remove group members.");
          }
          const uid = action.uid;
          if (!c.participants?.includes(uid)) throw new Error("That member is not in the group.");
          const participants = (c.participants || []).filter(x => x !== uid);
          const participantNames = { ...(c.participantNames || {}) };
          delete participantNames[uid];
          await updateDoc(doc(db, "conversations", c.id), { participants, participantNames, updatedAt: serverTimestamp() });
          activeConversation = { ...c, participants, participantNames };
          renderChatHeading();
          completed.push("Removed a member from the group");

        } else if (action.type === "update_group") {
          if (!activeConversation?.isGroup || activeConversation.id !== action.conversationId) {
            throw new Error("Open the target group before updating it.");
          }
          const c = activeConversation;
          if (c.createdBy !== currentUser.uid && !(c.admins || []).includes(currentUser.uid)) {
            throw new Error("You do not have permission to update this group.");
          }
          const updates = {
            updatedAt: serverTimestamp()
          };
          if (action.groupName) updates.groupName = String(action.groupName).trim().slice(0, 60);
          if (action.groupDescription !== undefined) updates.groupDescription = String(action.groupDescription).trim().slice(0, 300);
          if (action.groupPhotoUrl !== undefined) updates.groupPhotoUrl = validUrl(String(action.groupPhotoUrl || ""));
          if (!updates.groupName && !updates.groupDescription && !("groupPhotoUrl" in updates)) {
            throw new Error("No valid group changes were provided.");
          }
          await updateDoc(doc(db, "conversations", c.id), updates);
          activeConversation = { ...c, ...updates, updatedAt: Date.now() };
          renderChatHeading();
          completed.push("Updated group details");

        } else if (action.type === "toggle_group_admin") {
          if (!activeConversation?.isGroup || activeConversation.id !== action.conversationId) {
            throw new Error("Open the target group before changing admin status.");
          }
          const c = activeConversation;
          if (c.createdBy !== currentUser.uid) throw new Error("Only the group creator can change admin status.");
          if (action.uid === c.createdBy) throw new Error("The group creator is always an admin.");
          const admins = new Set(c.admins || [c.createdBy]);
          if (!c.participants?.includes(action.uid)) throw new Error("That member is not in the group.");
          if (action.makeAdmin === true) admins.add(action.uid);
          else admins.delete(action.uid);
          admins.add(c.createdBy);
          const nextAdmins = [...admins];
          await updateDoc(doc(db, "conversations", c.id), { admins: nextAdmins, updatedAt: serverTimestamp() });
          activeConversation = { ...c, admins: nextAdmins };
          completed.push(action.makeAdmin === true ? "Promoted group member to admin" : "Removed group admin role");

        } else if (action.type === "delete_group") {
          if (!activeConversation?.isGroup || activeConversation.id !== action.conversationId) {
            throw new Error("Open the target group before deleting it.");
          }
          const c = activeConversation;
          if (c.createdBy !== currentUser.uid) throw new Error("Only the group creator can delete this group.");
          const confirmation = String(action.reason || "Deleted by the group creator").trim().slice(0, 300);
          if (confirmation.length < 8) throw new Error("A group deletion reason must contain at least 8 characters.");
          await updateDoc(doc(db, "conversations", c.id), {
            deleted: true,
            deletedBy: currentUser.uid,
            deletionNote: confirmation,
            deletedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          if (stopMessageListener) stopMessageListener();
          stopMessageListener = null;
          activeConversation = null;
          activeConversationId = null;
          currentMessages = [];
          $("#chatActive").hidden = true;
          $("#chatPlaceholder").hidden = false;
          completed.push("Deleted the group");

        } else if (action.type === "send_message") {
          const conversation = currentConversations.find(c => c.id === action.conversationId);
          if (!conversation || !(conversation.participants || []).includes(currentUser.uid)) {
            throw new Error("That conversation is no longer available to your account.");
          }
          const text = String(action.text || "").trim();
          if (!text || text.length > 2000) throw new Error("Message must contain 1–2,000 characters.");
          await addDoc(collection(db, "conversations", action.conversationId, "messages"), {
            authorUid: currentUser.uid,
            authorName: publicProfile?.displayName || currentUser.displayName || "Member",
            text,
            kind: "text",
            createdAt: serverTimestamp()
          });
          await updateDoc(doc(db, "conversations", action.conversationId), {
            lastMessage: text.slice(0, 180),
            lastMessageSender: currentUser.uid,
            lastMessageAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          completed.push(`Sent a message in ${conversationLabel(conversation)}`);

        } else if (action.type === "edit_message") {
          const conversation = currentConversations.find(c => c.id === action.conversationId);
          if (!conversation || !(conversation.participants || []).includes(currentUser.uid)) throw new Error("Conversation unavailable.");
          const ref = doc(db, "conversations", action.conversationId, "messages", action.messageId);
          const snap = await getDoc(ref);
          if (!snap.exists()) throw new Error("Message not found.");
          const message = snap.data();
          if (message.authorUid !== currentUser.uid) throw new Error("You can edit only your own messages.");
          const created = tsMillis(message.createdAt);
          if (!created || Date.now() - created > 15 * 60 * 1000) throw new Error("Messages can only be edited within 15 minutes.");
          const text = String(action.text || "").trim();
          if (!text || text.length > 2000) throw new Error("Message must contain 1–2,000 characters.");
          await updateDoc(ref, { text, edited: true, editedAt: serverTimestamp() });
          completed.push("Edited your message");

        } else if (action.type === "delete_message") {
          const conversation = currentConversations.find(c => c.id === action.conversationId);
          if (!conversation || !(conversation.participants || []).includes(currentUser.uid)) throw new Error("Conversation unavailable.");
          const ref = doc(db, "conversations", action.conversationId, "messages", action.messageId);
          const snap = await getDoc(ref);
          if (!snap.exists()) throw new Error("Message not found.");
          const message = snap.data();
          const isGroupAdmin = Boolean(conversation.isGroup && (conversation.createdBy === currentUser.uid || (conversation.admins || []).includes(currentUser.uid)));
          const created = tsMillis(message.createdAt);
          if (action.forEveryone) {
            if (!((message.authorUid === currentUser.uid || isGroupAdmin) && created && Date.now() - created <= 60 * 60 * 1000)) {
              throw new Error("You do not have permission to delete this message for everyone.");
            }
            await updateDoc(ref, { text: "This message was deleted.", deleted: true, deletedAt: serverTimestamp() });
            completed.push("Deleted a message for everyone");
          } else {
            await updateDoc(ref, { [`hiddenForBy.${currentUser.uid}`]: true });
            completed.push("Removed a message from your view");
          }

        } else if (action.type === "react_message") {
          const conversation = currentConversations.find(c => c.id === action.conversationId);
          if (!conversation || !(conversation.participants || []).includes(currentUser.uid)) throw new Error("Conversation unavailable.");
          const ref = doc(db, "conversations", action.conversationId, "messages", action.messageId);
          const snap = await getDoc(ref);
          if (!snap.exists()) throw new Error("Message not found.");
          const reactions = { ...(snap.data().reactions || {}) };
          if (reactions[currentUser.uid] === action.emoji) delete reactions[currentUser.uid];
          else reactions[currentUser.uid] = action.emoji || "👍";
          await updateDoc(ref, { reactions });
          completed.push("Updated a message reaction");

        } else if (action.type === "forward_message") {
          const sourceConversation = currentConversations.find(c => c.id === action.conversationId);
          const targetConversation = currentConversations.find(c => c.id === action.targetConversationId);
          if (!sourceConversation || !targetConversation) throw new Error("Source or destination conversation is unavailable.");
          if (!(sourceConversation.participants || []).includes(currentUser.uid) || !(targetConversation.participants || []).includes(currentUser.uid)) {
            throw new Error("You do not have access to both conversations.");
          }
          const sourceRef = doc(db, "conversations", action.conversationId, "messages", action.messageId);
          const sourceSnap = await getDoc(sourceRef);
          if (!sourceSnap.exists()) throw new Error("Message not found.");
          const source = sourceSnap.data();
          if (source.attachment) throw new Error("Only text messages can be forwarded directly.");
          const text = String(source.text || "");
          await addDoc(collection(db, "conversations", action.targetConversationId, "messages"), {
            authorUid: currentUser.uid,
            authorName: publicProfile?.displayName || currentUser.displayName || "Member",
            text,
            kind: "text",
            forwarded: true,
            createdAt: serverTimestamp()
          });
          await updateDoc(doc(db, "conversations", action.targetConversationId), {
            lastMessage: text.slice(0, 180),
            lastMessageSender: currentUser.uid,
            lastMessageAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          completed.push("Forwarded a message");

        } else if (action.type === "hide_conversation") {
          const conversation = currentConversations.find(c => c.id === action.conversationId);
          if (!conversation || !(conversation.participants || []).includes(currentUser.uid)) throw new Error("Conversation unavailable.");
          const ref = doc(db, "conversations", action.conversationId);
          await updateDoc(ref, { [`hiddenForBy.${currentUser.uid}`]: true, updatedAt: serverTimestamp() });
          completed.push("Hidden the conversation");

        } else if (action.type === "clear_conversation") {
          const conversation = currentConversations.find(c => c.id === action.conversationId);
          if (!conversation || !(conversation.participants || []).includes(currentUser.uid)) throw new Error("Conversation unavailable.");
          const snap = await getDocs(collection(db, "conversations", action.conversationId, "messages"));
          const writes = snap.docs.map(m => updateDoc(m.ref, { [`hiddenForBy.${currentUser.uid}`]: true }));
          await Promise.all(writes);
          completed.push("Cleared the conversation from your view");

        } else if (action.type === "create_project") {
          const title = String(action.title || "").trim();
          const description = String(action.description || "").trim();
          if (!title || !description) throw new Error("Project title and description are required.");
          await addDoc(collection(db, "projects"), {
            ownerUid: currentUser.uid,
            ownerName: publicProfile?.displayName || currentUser.displayName || "Member",
            title: title.slice(0, 120),
            description: description.slice(0, 2000),
            techStack: Array.isArray(action.techStack) ? action.techStack.slice(0, 20) : [],
            projectUrl: "",
            githubUrl: "",
            visibility: action.visibility === "private" ? "private" : "public",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
          await loadProjects();
          navigateToRoute("profile");
          completed.push(`Created ${action.visibility === "private" ? "private" : "public"} project “${title}”`);

        } else if (action.type === "delete_project") {
          const projectRef = doc(db, "projects", action.projectId);
          const snap = await getDoc(projectRef);
          if (!snap.exists()) throw new Error("Project not found.");
          if (snap.data().ownerUid !== currentUser.uid) throw new Error("You can delete only your own projects.");
          await deleteDoc(projectRef);
          await loadProjects();
          completed.push("Deleted your project");

        } else if (action.type === "update_profile") {
          const updates = { updatedAt: serverTimestamp() };
          const publicUpdates = { updatedAt: serverTimestamp() };
          if (action.displayName) {
            updates.displayName = action.displayName;
            updates["profileData.displayName"] = action.displayName;
            publicUpdates.displayName = action.displayName;
            publicUpdates.nameLower = action.displayName.toLowerCase();
          }
          if (action.bio !== undefined) {
            updates["profileData.bio"] = action.bio;
            publicUpdates.bio = action.bio;
          }
          await updateDoc(doc(db, "users", currentUser.uid), updates);
          if (publicProfile?.profileVisibility !== "private") await updateDoc(doc(db, "publicProfiles", currentUser.uid), publicUpdates);
          if (action.displayName) await updateAuthProfile(currentUser, { displayName: action.displayName }).catch(() => {});
          privateProfile = { ...(privateProfile || {}), ...(action.displayName ? { displayName: action.displayName } : {}), profileData: { ...(privateProfile?.profileData || {}), ...(action.displayName ? { displayName: action.displayName } : {}), ...(action.bio !== undefined ? { bio: action.bio } : {}) } };
          if (publicProfile) publicProfile = { ...publicProfile, ...(action.displayName ? { displayName: action.displayName, nameLower: action.displayName.toLowerCase() } : {}), ...(action.bio !== undefined ? { bio: action.bio } : {}) };
          renderMyProfile();
          loadSettingsUI();
          completed.push("Updated your profile details");

        } else if (action.type === "update_settings") {
          const prefs = readAppPrefs();
          Object.assign(prefs, {
            ...(action.theme ? { theme: action.theme } : {}),
            ...(action.motion ? { motion: action.motion } : {}),
            ...(action.textSize ? { textSize: action.textSize } : {})
          });
          localStorage.setItem("hackverse-app-preferences", JSON.stringify(prefs));
          applyAppPrefs();
          loadSettingsUI();
          completed.push("Updated interface settings");
        }
      } catch (error) {
        console.error("AI ACTION FAILED:", action?.type, action, error);
        fail(action, error);
      }
    }

    pendingAiActions = [];
    renderAiActionReview();

    const resultParts = [];
    if (completed.length) resultParts.push(`Completed ${completed.length} action${completed.length === 1 ? "" : "s"}: ${completed.join("; ")}.`);
    if (failed.length) resultParts.push(`Could not complete ${failed.length} action${failed.length === 1 ? "" : "s"}: ${failed.join(" | ")}`);
    const resultText = resultParts.join(" ") || "No actions were applied.";

    if (failed.length && completed.length === 0) toast(`${failed.length} AI action${failed.length === 1 ? "" : "s"} failed.`); else if (completed.length) toast(`${completed.length} AI action${completed.length === 1 ? "" : "s"} applied.`);

    await persistAiMessage("assistant", resultText);
    if (activeAiConversationId) {
      await updateDoc(doc(db, "aiConversations", activeAiConversationId), {
        preview: resultText.slice(0, 120),
        updatedAt: serverTimestamp()
      });
    }
    await loadAiHistory();
  } catch (error) {
    console.error("AI executor failed", error);
    toast(`AI executor error: ${friendlyError(error)}`);
  }
}

function readAppPrefs(){try{return JSON.parse(localStorage.getItem("hackverse-app-preferences")||"{}");}catch{return {};}}
function applyAppPrefs(){const p=readAppPrefs();const theme=p.theme||localStorage.getItem("hackverse-theme")||"dark";document.body.classList.toggle("light",theme==="light");document.documentElement.style.colorScheme=theme==="light"?"light":"dark";const themeMeta=document.querySelector('meta[name="theme-color"]');if(themeMeta)themeMeta.content=theme==="light"?"#FFFFFF":"#222222";const toggle=$("#themeToggle");if(toggle){toggle.setAttribute("aria-label",theme==="light"?"Switch to dark mode":"Switch to light mode");toggle.title=theme==="light"?"Switch to dark mode":"Switch to light mode";}document.body.classList.toggle("reduce-motion",p.motion==="reduced"||p.reduceMotion===true);document.body.classList.toggle("text-large",p.textSize==="large");document.body.classList.toggle("text-larger",p.textSize==="larger");document.body.dataset.fontFamily=p.fontFamily||"dm";}
function saveAppPrefs(){const p={theme:$("#settingTheme").value,motion:$("#settingMotion").value,fontFamily:$("#settingFontFamily").value,reduceMotion:$("#prefReduceMotion").checked,textSize:$("#settingTextSize").value,inApp:$("#prefInApp").checked,desktop:$("#prefDesktop").checked,opportunity:$("#prefOpportunity").checked,sound:$("#prefSound").checked};localStorage.setItem("hackverse-app-preferences",JSON.stringify(p));localStorage.setItem("hackverse-theme",p.theme);applyAppPrefs();renderNotificationCenter();$("#settingsSaveStatus").textContent="Preferences saved just now.";if(p.desktop&&"Notification" in window&&Notification.permission==="default")Notification.requestPermission().then(result=>{if(result!=="granted"){const next=readAppPrefs();next.desktop=false;localStorage.setItem("hackverse-app-preferences",JSON.stringify(next));$("#prefDesktop").checked=false;toast("Browser notifications were not allowed.");}});}
async function saveNetworkCountPrivacy(visible) {
  if (!requireAccount()) return;
  const toggle = $("#settingShowNetworkCounts");
  if (toggle) toggle.disabled = true;
  try {
    const result = await socialRequest("profile-network-privacy", { showNetworkCounts: Boolean(visible) });
    if (publicProfilePageData?.profile) publicProfilePageData.profile.show_network_counts = result.show_network_counts;
    if (toggle) toggle.checked = result.show_network_counts !== false;
    toast(result.show_network_counts === false ? "Follower and following counts are now hidden on your public profile." : "Your network counts are visible on your public profile.");
  } catch (error) {
    if (toggle) toggle.checked = !visible;
    toast(error.message.includes("show_network_counts") ? "Apply supabase-profile-network-privacy-v24.sql in Supabase, then try again." : error.message);
  } finally { if (toggle) toggle.disabled = false; }
}
function loadSettingsUI(){const p=readAppPrefs();$("#settingTheme").value=p.theme||localStorage.getItem("hackverse-theme")||(document.body.classList.contains("light")?"light":"dark");$("#settingMotion").value=p.motion||"full";$("#settingFontFamily").value=p.fontFamily||"dm";$("#prefReduceMotion").checked=Boolean(p.reduceMotion);$("#settingTextSize").value=p.textSize||"normal";$("#prefInApp").checked=p.inApp!==false;$("#prefDesktop").checked=Boolean(p.desktop);$("#prefOpportunity").checked=p.opportunity!==false;$("#prefSound").checked=Boolean(p.sound);$("#settingsAccountName").textContent=publicProfile?.displayName||currentUser?.displayName||"Guest session";$("#settingsAccountEmail").textContent=currentUser?.email||"Sign in to manage your account.";$("#settingProfileVisibility").value=publicProfile?.profileVisibility||"public";const networkToggle=$("#settingShowNetworkCounts");if(networkToggle)networkToggle.checked=publicProfilePageData?.profile?.show_network_counts!==false;void loadNetworkCountPrivacySetting();}
async function loadNetworkCountPrivacySetting(){const toggle=$("#settingShowNetworkCounts");if(!toggle||!currentUser)return;try{const result=await socialRequest("profile-network-privacy-get",{});toggle.checked=result.show_network_counts!==false;}catch(error){console.warn("Could not load profile network visibility preference:",error?.message||error);}}
function upcomingSavedDeadlines(){if(!currentUser||readAppPrefs().opportunity===false)return [];const now=Date.now();return events.filter(e=>savedIds.has(e.id)).map(e=>({...e,deadlineMs:tsMillis(e.registrationDeadline)})).filter(e=>e.deadlineMs>now&&e.deadlineMs<=now+14*86400000).sort((a,b)=>a.deadlineMs-b.deadlineMs);}
function notifyUpcomingDeadlines(){const prefs=readAppPrefs();if(!currentUser||!prefs.desktop||!("Notification" in window)||Notification.permission!=="granted")return;for(const e of upcomingSavedDeadlines()){const key=`hv-deadline-notified-${currentUser.uid}-${e.id}`;const stamp=String(e.deadlineMs);if(localStorage.getItem(key)===stamp)continue;localStorage.setItem(key,stamp);try{const days=Math.max(0,Math.ceil((e.deadlineMs-Date.now())/86400000));const n=new Notification("Saved opportunity deadline",{body:`${e.title||"A saved opportunity"} closes in ${days} day${days===1?"":"s"}.`,tag:`deadline-${e.id}`});n.onclick=()=>{window.focus();navigateToRoute("opportunities");viewEvent(e.id);};}catch{}}}
function renderNotificationCenter(){
  const feed=$("#notificationFeed");if(!feed)return;const prefs=readAppPrefs();
  if(!currentUser){feed.innerHTML='<div class="empty-note">Sign in to view your notifications and chat activity.</div>';$("#notificationBadge").hidden=true;$("#unreadChatCount").textContent="0";$("#activeChatCount").textContent="0";$("#savedOpportunityCount").textContent="0";return;}
  const unread=currentConversations.filter(chatIsUnread);const unreadCount=unread.length;const reminders=upcomingSavedDeadlines();
  $("#unreadChatCount").textContent=String(unreadCount);$("#activeChatCount").textContent=String(currentConversations.length);$("#savedOpportunityCount").textContent=String(savedIds.size);
  const badge=$("#notificationBadge");const totalAlerts=unreadCount+reminders.length;badge.hidden=totalAlerts===0;badge.textContent=totalAlerts>9?"9+":String(totalAlerts);
  if(prefs.inApp===false){feed.innerHTML='<div class="empty-note">In-app activity is paused in your preferences.</div>';return;}
  const rows=[...currentConversations].sort((a,b)=>tsMillis(b.lastMessageAt)-tsMillis(a.lastMessageAt)).slice(0,30);
  const chatHtml=rows.length?'<div class="notification-section-heading">MESSAGES & CONVERSATIONS</div>'+rows.map(c=>{const unreadNow=chatIsUnread(c);const when=tsMillis(c.lastMessageAt)?new Date(tsMillis(c.lastMessageAt)).toLocaleString():"Recently";const preview=c.lastMessage||"Conversation updated";return `<button class="notification-item ${unreadNow?"unread":""}" type="button" data-open-notification-chat="${esc(c.id)}"><span class="notification-icon">${c.isGroup?"✦":"↗"}</span><span><b>${esc(conversationLabel(c))}${unreadNow?" · New message":""}</b><small>${esc(preview)}</small><time>${esc(when)}</time></span><i>${unreadNow?"NEW":"CHAT"}</i></button>`;}).join("") : "";
  const deadlineHtml=reminders.length?'<div class="notification-section-heading">SAVED OPPORTUNITY DEADLINES</div>'+reminders.map(e=>{const days=Math.max(0,Math.ceil((e.deadlineMs-Date.now())/86400000));return `<button class="notification-item deadline-item" type="button" data-open-notification-event="${esc(e.id)}"><span class="notification-icon">◷</span><span><b>${esc(e.title||"Saved opportunity")}</b><small>Registration closes in ${days} day${days===1?"":"s"} · ${esc(e.organizer||e.sourceName||"Organiser not listed")}</small><time>${new Date(e.deadlineMs).toLocaleDateString()}</time></span><i>DEADLINE</i></button>`;}).join("") : "";
  feed.innerHTML=chatHtml+deadlineHtml||'<div class="empty-note">You are all caught up. New chat activity and saved-opportunity deadlines will appear here.</div>';
  feed.querySelectorAll("[data-open-notification-chat]").forEach(b=>b.onclick=()=>{const c=currentConversations.find(x=>x.id===b.dataset.openNotificationChat);if(c){navigateToRoute("messages");selectConversation(c);}});
  feed.querySelectorAll("[data-open-notification-event]").forEach(b=>b.onclick=()=>{navigateToRoute("opportunities");viewEvent(b.dataset.openNotificationEvent);});
}
function playAppNotificationTone(){try{const AudioContextClass=window.AudioContext||window.webkitAudioContext;if(!AudioContextClass)return;const context=new AudioContextClass();const oscillator=context.createOscillator();const gain=context.createGain();oscillator.type="sine";oscillator.frequency.value=740;gain.gain.setValueAtTime(0.0001,context.currentTime);gain.gain.exponentialRampToValueAtTime(0.08,context.currentTime+0.02);gain.gain.exponentialRampToValueAtTime(0.0001,context.currentTime+0.16);oscillator.connect(gain);gain.connect(context.destination);oscillator.start();oscillator.stop(context.currentTime+0.17);oscillator.onended=()=>context.close().catch(()=>{});}catch{}}
function notifyIncomingActivity(rows){if(!currentUser)return;const prefs=readAppPrefs();for(const c of rows){if(c.lastMessageSender===currentUser.uid||!chatIsUnread(c))continue;const stamp=tsMillis(c.lastMessageAt);const key=`hv-notified-${currentUser.uid}-${c.id}`;if(!stamp||Number(localStorage.getItem(key)||0)>=stamp)continue;localStorage.setItem(key,String(stamp));if(prefs.sound)playAppNotificationTone();if(prefs.desktop&&"Notification" in window&&Notification.permission==="granted"){try{const n=new Notification(conversationLabel(c),{body:c.lastMessage||"New message",tag:c.id});n.onclick=()=>{window.focus();navigateToRoute("messages");selectConversation(c);};}catch{}}}}
function showSettingsTab(tab){$$('[data-settings-panel]').forEach(p=>p.classList.toggle("active",p.dataset.settingsPanel===tab));$$('[data-settings-tab]').forEach(b=>b.classList.toggle("active",b.dataset.settingsTab===tab));}
const tourSteps=[
 {route:"feed",selector:"#builderFeedPage .section-heading",title:"Builder feed",text:"Ship project launches, demos and progress updates. Builders can upvote, comment, repost, save and share public posts. You can control post visibility when publishing."},
 {route:"home",selector:".hero-copy",title:"Welcome to HackTheta",text:"Your builder network starts here. Discover opportunities, build your profile, meet collaborators and turn your ideas into real projects. The top navigation opens dedicated sections rather than stacking every feature on one screen."},
 {route:"opportunities",selector:"#opportunitiesContent, #opportunitiesSignInGate",title:"Opportunity radar",text:"Browse public hackathons, case competitions, coding events, bootcamps and courses without signing in. Filter by skill, country, format, eligibility, cost and deadline. Saving opportunities requires an account."},
 {route:"career",selector:"#careerPage .career-hero",title:"Career Match",text:"Analyse a resume against a target role, plan skill development, practise interviews and track applications."},
 {route:"people",selector:"#people .section-heading",title:"Community directory",text:"Search discoverable builders by their public profile, interests and skills. Open a profile to understand a builder's background, then start a direct conversation or invite them to a project group."},
 {route:"career",selector:"#careerPage .career-hero",title:"Career Match",text:"Analyse a resume against a target role, plan skill development, practise interviews and track applications."},
 {route:"people",selector:"#smartTeamBtn",title:"Automatic team builder",text:"Describe your project, choose team size and roles, and run the matching engine. Balanced mode spreads complementary skills across teams; you can review and select people before creating chats."},
 {route:"messages",selector:".chat-workspace",title:"Messaging workspace",text:"Your chat area supports direct and group conversations, live message updates, replies, reactions, edit/delete, files, voice notes, read receipts and typing indicators. Open a name or group details to view member profiles."},
 {route:"aiwish",selector:"#aiWishPage",title:"AI Wish workspace",text:"Describe a website task in plain language. AI Wish prepares supported changes and waits for your approval before applying them."},
 {route:"profile",selector:"#myProfilePanel",title:"Your builder profile",text:"Your profile is your professional identity on HackTheta. Add skills, education, interests, links and availability, then showcase the projects you build. Your public visibility is controlled in Settings."},
 {route:"notifications",selector:"#activitySummary",title:"Notification centre",text:"Track unread chats and saved opportunity deadlines here. Desktop alerts work while HackTheta is open and your browser has granted notification permission."},
 {route:"settings",selector:".settings-grid",title:"Settings and personalisation",text:"Choose the theme, motion level, text size, notification preferences and profile visibility. Changes are stored in this browser, while your profile visibility is stored with your Supabase profile."},
 {route:"home",selector:"#aiLaunchBtn",title:"Meet HackTheta AI",text:"Open the floating Agent37 chatbot for website help. Use the dedicated AI Wish page to describe tasks and review supported website actions before applying them. AI access depends on the server credentials being configured."}
];
let activeTourIndex=-1;
function removeTourHighlight(){document.querySelectorAll(".tour-highlight").forEach(el=>el.classList.remove("tour-highlight"));}
function renderTourStep(index){activeTourIndex=Math.max(0,Math.min(index,tourSteps.length-1));const step=tourSteps[activeTourIndex];removeTourHighlight();if(currentRouteName()!==step.route)navigateToRoute(step.route);setTimeout(()=>{const target= [...document.querySelectorAll(step.selector)].find(el=>!el.hidden&&el.getClientRects().length) || document.querySelector("main");target?.scrollIntoView({behavior:readAppPrefs().motion==="reduced"?"auto":"smooth",block:"center"});target?.classList.add("tour-highlight");$("#tourStepCount").textContent=`GUIDE ${activeTourIndex+1} / ${tourSteps.length}`;$("#tourProgressBar").style.width=`${((activeTourIndex+1)/tourSteps.length)*100}%`;$("#tourTitle").textContent=step.title;$("#tourDescription").textContent=step.text;$("#tourBackBtn").disabled=activeTourIndex===0;$("#tourNextBtn").textContent=activeTourIndex===tourSteps.length-1?"Finish tour ✓":"Next →";},180);}
function startWebsiteTour(){activeTourIndex=0;$("#tourOverlay").hidden=false;renderTourStep(0);}
function endWebsiteTour(){removeTourHighlight();$("#tourOverlay").hidden=true;activeTourIndex=-1;localStorage.setItem("hackverse-tour-complete","1");}
// Career Match v21 — lazy, local-first career workspace.
const careerSkills = [
  {name:"JavaScript",aliases:["javascript","js"]},{name:"TypeScript",aliases:["typescript","ts"]},{name:"React",aliases:["react","reactjs","react.js"]},{name:"Next.js",aliases:["next.js","nextjs"]},{name:"HTML",aliases:["html","html5"]},{name:"CSS",aliases:["css","css3"]},{name:"Node.js",aliases:["node.js","nodejs"]},{name:"Python",aliases:["python","py"]},{name:"Java",aliases:["java"]},{name:"C++",aliases:["c++","cpp"]},{name:"SQL",aliases:["sql","mysql","postgresql","postgres"]},{name:"Git",aliases:["git","github","gitlab"]},{name:"REST APIs",aliases:["rest api","restful api","rest apis"]},{name:"Firebase",aliases:["firebase","firestore"]},{name:"Supabase",aliases:["supabase"]},{name:"Docker",aliases:["docker","containers"]},{name:"AWS",aliases:["aws","amazon web services"]},{name:"Machine Learning",aliases:["machine learning","ml"]},{name:"Data Analysis",aliases:["data analysis","data analytics"]},{name:"Figma",aliases:["figma"]},{name:"Testing",aliases:["unit testing","jest","vitest","testing"]},{name:"Accessibility",aliases:["accessibility","wcag","a11y"]},{name:"Communication",aliases:["communication","written communication"]},{name:"Problem Solving",aliases:["problem solving","analytical skills"]}
];
const careerState = { analysis:null, days:7, questionIndex:0, questions:[], initialized:false, userKey:null, scannedPdf:null };
function careerStorageKey(){return `hv-career-v21:${currentUser?.uid||"guest"}`;}
function careerRead(){try{return JSON.parse(localStorage.getItem(careerStorageKey())||"{}");}catch{return {};}}
function careerWrite(patch){const next={...careerRead(),...patch,updatedAt:Date.now()};localStorage.setItem(careerStorageKey(),JSON.stringify(next));return next;}
function careerSetTab(tab){$$('[data-career-tab]').forEach(b=>b.classList.toggle("active",b.dataset.careerTab===tab));$$('[data-career-panel]').forEach(p=>p.classList.toggle("active",p.dataset.careerPanel===tab));}
function careerTextHasSkill(text, skill){const escaped=skill.aliases.map(a=>a.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|");return new RegExp(`(^|[^a-z0-9+#.])(?:${escaped})(?=$|[^a-z0-9+#.])`,"i").test(text);}
function careerEvidence(text,skill){const lower=text.toLowerCase();for(const alias of skill.aliases){const at=lower.indexOf(alias);if(at>=0)return text.slice(Math.max(0,at-70),Math.min(text.length,at+alias.length+90)).replace(/\s+/g," ").trim();}return "";}
async function careerExtractPdf(file){
  if(file.size>12*1024*1024)throw new Error("Please choose a PDF under 12 MB.");
  const status=$("#careerResumeStatus");status.textContent="Reading PDF locally…";
  try{
    const pdfjs=await import("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs";
    const data=await file.arrayBuffer(),pdf=await pdfjs.getDocument({data}).promise;let pages=[];
    for(let n=1;n<=Math.min(pdf.numPages,40);n++){const page=await pdf.getPage(n),content=await page.getTextContent();pages.push(content.items.map(x=>x.str||"").join(" "));}
    const text=pages.join("\n\n").trim();
    if(!text)return {text:"",scanned:true};
    return {text,scanned:false};
  }catch(error){throw new Error(`PDF text extraction could not run (${error.message}). You can paste the resume text instead.`);}
}
function careerAnalyse(){
  const resume=$("#careerResumeText").value.trim(),jd=$("#careerJobDescription").value.trim(),role=$("#careerTargetRole").value.trim();
  if(resume.length<40){$("#careerResumeStatus").textContent="Add at least a few lines of resume text before analysing.";return;}
  if(jd.length<40){$("#careerResumeStatus").textContent="Add the target job description so the comparison has evidence.";return;}
  const jdSkills=careerSkills.filter(s=>careerTextHasSkill(jd,s));
  const resumeSkills=careerSkills.filter(s=>careerTextHasSkill(resume,s));
  const matched=jdSkills.filter(s=>resumeSkills.some(r=>r.name===s.name));
  const relatedSkillMap={"React":["JavaScript"],"Next.js":["React","JavaScript"],"TypeScript":["JavaScript"],"Node.js":["JavaScript"],"SQL":["Data Analysis"],"Docker":["Node.js","Python"],"AWS":["Docker"]};
  const partial=jdSkills.filter(s=>!matched.includes(s)&&((relatedSkillMap[s.name]||[]).some(name=>resumeSkills.some(r=>r.name===name))));
  const missing=jdSkills.filter(s=>!matched.includes(s)&&!partial.includes(s));
  const preferredPattern=/\b(preferred|nice to have|bonus|good to have|desirable)\b/i;
  const requirements=jd.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const evidence=jdSkills.map(skill=>{const snippet=careerEvidence(jd,skill);const line=requirements.find(x=>x.toLowerCase().includes(snippet.slice(0,Math.min(20,snippet.length)).toLowerCase()))||snippet;const frequency=skill.aliases.reduce((n,a)=>n+(jd.match(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"gi"))||[]).length,0);return {skill:skill.name,matched:matched.includes(skill),partial:partial.includes(skill),evidence:snippet||line,priority:preferredPattern.test(line)?"Preferred / unclear":"Likely required",frequency};});
  const score=jdSkills.length?Math.round((matched.length+partial.length*.5)/jdSkills.length*100):null;
  const gapPriorities=evidence.filter(e=>!e.matched).map(e=>{const difficulty=/advanced|expert|architect|lead/i.test(e.evidence)?"Advanced":/3\+ years|senior|production/i.test(e.evidence)?"Intermediate":"Foundational";const hours=difficulty==="Advanced"?"20–40 hours":difficulty==="Intermediate"?"8–20 hours":"4–8 hours";const related=({"React":["JavaScript"],"Next.js":["React","JavaScript"],"TypeScript":["JavaScript"],"Node.js":["JavaScript"],"SQL":["Data Analysis"],"Docker":["Node.js","Python"],"AWS":["Docker"]})[e.skill]||[];const impact=e.priority.startsWith("Preferred")?"Moderate":(e.frequency||0)>=2?"High":"Medium";return {...e,difficulty,hours,related,impact,reason:`${e.frequency||1} mention(s) in the job description; ${e.priority.toLowerCase()}. ${related.length?`Potential transferable foundation: ${related.join(", ")}.`:"No direct transferable skill alias was detected."}`};}).sort((a,b)=>(a.priority.startsWith("Preferred")?1:0)-(b.priority.startsWith("Preferred")?1:0)||(b.frequency||0)-(a.frequency||0));
  const result={role:role||"Target role",score,matched:matched.map(x=>x.name),partial:partial.map(x=>x.name),missing:missing.map(x=>x.name),resumeSkills:resumeSkills.map(x=>x.name),evidence,gapPriorities,sections:["education","experience","projects","skills","certifications","achievements"].map(name=>({name,found:new RegExp(`\\b${name}\\b`,"i").test(resume)})),analyzedAt:Date.now()};
  careerState.analysis=result;careerWrite({analysis:result});careerRenderAnalysis(result);careerUpdateMetrics();careerRenderRoadmap();careerRenderSprint();careerBuildQuestions();
  const nextGaps=[...missing,...partial].slice(0,3);$("#careerNextAction").textContent=nextGaps.length?`Start with ${nextGaps.map(x=>x.name).join(", ")}.`:"Strengthen your evidence and prepare for interviews.";
  $("#careerNextDescription").textContent=nextGaps.length?"These requirements were not fully matched in the resume text. Check your actual experience and transferable skills before updating your resume.":"Your detected skills cover the listed requirements. Review evidence and practise explaining your contributions.";
  $("#careerResumeStatus").textContent=`Compared ${jdSkills.length} detected job skills with ${resumeSkills.length} detected resume skills. Mention does not prove proficiency.`;
}
function careerRenderAnalysis(r){
  const box=$("#careerAnalysisResults");const group=(title,items,cls)=>`<div class="career-skill-group ${cls}"><b>${title} <span>${items.length}</span></b><div>${items.map(x=>`<span class="career-skill-chip">${esc(x)}</span>`).join("")||'<small>None detected</small>'}</div></div>`;
  const priorityHtml=(r.gapPriorities||[]).map((g,i)=>`<article class="career-gap-priority"><b><span>${i+1}</span> ${esc(g.skill)}</b><small>${esc(g.impact)} impact · ${esc(g.difficulty)} · estimated first learning sprint ${esc(g.hours)} · ${g.frequency} mention(s)</small><p>${esc(g.reason)}</p></article>`).join("");
  box.innerHTML=`<div class="career-score-card"><div class="career-score-ring" style="--score:${r.score||0}"><strong>${r.score===null?"—":r.score+"%"}</strong><small>skill overlap</small></div><div><span class="career-kicker">${esc(r.role)}</span><h3>${r.score===null?"Not enough recognised skills":"Your resume-to-role snapshot"}</h3><p>Score = full credit for detected matches + half credit for adjacent transferable skills, divided by detected job-description skills. It is not a hiring probability or a proficiency measure.</p><small>${r.matched.length} matched · ${(r.partial||[]).length} partially matched · ${r.missing.length} not detected</small></div></div><div class="career-skill-groups">${group("Matched skills",r.matched,"is-matched")}${group("Partially matched / transferable",r.partial||[],"is-partial")}${group("Missing skills",r.missing,"is-missing")}${group("Other detected resume skills",r.resumeSkills.filter(x=>!r.matched.includes(x)),"is-other")}</div><div class="career-gap-dashboard"><h3>Priority skill gaps</h3>${priorityHtml||'<p>No missing detected skills. Review the matched evidence and role expectations.</p>'}</div><div class="career-section-signals"><b>Resume section signals</b>${(r.sections||[]).map(x=>`<span class="${x.found?"found":"not-found"}">${x.found?"✓":"○"} ${esc(x.name)}</span>`).join("")}</div><div class="career-evidence"><h3>Job-description evidence</h3>${r.evidence.map(e=>`<article><div><b>${esc(e.skill)}</b><span class="career-evidence-state ${e.matched?"matched":"missing"}">${e.matched?"Detected in resume":e.partial?"Adjacent skill detected":"Not detected"}</span></div><p>“${esc(e.evidence)}”</p><small>${esc(e.priority)} · Verify the context and level before treating this as a requirement.</small></article>`).join("")||'<p>No recognised skills found. Try a more detailed job description.</p>'}</div>`;
}
function careerRenderRoadmap(){
  const r=careerState.analysis||careerRead().analysis;const box=$("#careerRoadmapContent");if(!r){box.innerHTML='<div class="career-empty-state"><b>Analyse a role first.</b><p>Your roadmap is built from detected skill gaps.</p></div>';return;}
  const skills=[...r.missing,...(r.partial||[])].slice(0,3);const days=careerState.days;const objectives=skills.length?skills:["Evidence review","Project storytelling","Interview practice"];
  const tasks=Array.from({length:days},(_,i)=>{const skill=objectives[i%objectives.length];const phase=i<Math.ceil(days*.35)?"Learn":i<Math.ceil(days*.72)?"Practise":"Build & reflect";const activity=phase==="Learn"?`Study the fundamentals of ${skill}; write a one-page concept note.`:phase==="Practise"?`Complete two small exercises using ${skill}; record what was difficult.`:`Build or improve a small project using ${skill}; document your contribution.`;const resource=`Start with the official ${skill} documentation or a reputable free beginner course; verify the source before following it.`;return {day:i+1,skill,phase,activity,resource};});
  const done=new Set(careerRead().roadmapDone||[]);box.innerHTML=`<div class="career-roadmap-summary"><b>${days}-day readiness plan</b><span>Priorities: ${skills.length?skills.map(esc).join(" · "):"strengthen your existing evidence"}</span><div class="career-roadmap-progress"><i style="width:${Math.round(done.size/days*100)}%"></i></div><small>${done.size} of ${days} days checked off</small></div><div class="career-roadmap-list">${tasks.map(t=>`<label class="career-roadmap-day ${done.has(t.day)?"done":""}"><input type="checkbox" data-roadmap-day="${t.day}" ${done.has(t.day)?"checked":""}><span class="career-day-number">${String(t.day).padStart(2,"0")}</span><span><b>Day ${t.day} · ${esc(t.phase)} ${esc(t.skill)}</b><small>${esc(t.activity)}</small><small>Resource: ${esc(t.resource)}</small></span></label>`).join("")}</div>`;
  box.querySelectorAll("[data-roadmap-day]").forEach(c=>c.addEventListener("change",()=>{const set=new Set(careerRead().roadmapDone||[]);c.checked?set.add(Number(c.dataset.roadmapDay)):set.delete(Number(c.dataset.roadmapDay));careerWrite({roadmapDone:[...set]});careerRenderRoadmap();careerUpdateMetrics();}));
}
function careerRenderSprint(){const r=careerState.analysis||careerRead().analysis;const box=$("#careerSprintContent");if(!r){box.innerHTML='<div class="career-empty-state"><b>Analyse a role to unlock skill sprints.</b></div>';return;}const skills=[...r.missing,...(r.partial||[])].slice(0,3);const selected=careerRead().sprintSkill||skills[0]||r.matched[0]||"Project communication";const state=careerRead().sprintState||{};const current=state[selected]||"learning";const badge=current==="project-tested"?"✦ Project-tested badge":current==="practiced"?"✧ Practice badge":"Starter sprint";box.innerHTML=`<div class="career-sprint-card"><div class="career-sprint-visual"><span>⚡</span><i></i><b></b></div><div><span class="career-kicker">CURRENT SPRINT</span><h3>${esc(selected)}</h3><p>Challenge: build a tiny practical example, write down one design decision and explain what you would improve next.</p><div class="career-sprint-controls"><select id="careerSprintSkill">${(skills.length?skills:[selected]).map(s=>`<option ${s===selected?"selected":""}>${esc(s)}</option>`).join("")}</select><select id="careerSprintStatus"><option value="learning" ${current==="learning"?"selected":""}>Learning</option><option value="practiced" ${current==="practiced"?"selected":""}>Practised</option><option value="project-tested" ${current==="project-tested"?"selected":""}>Project-tested</option></select><button class="career-btn career-btn-primary" id="careerSprintSave">Save progress</button></div><small>Progress labels reflect your self-assessment, not verified skill mastery. · ${badge}</small></div></div>`;
  $("#careerSprintConfidence").value=String((careerRead().sprintConfidence||{})[selected]||3);$("#careerSprintSkill").onchange=e=>{careerWrite({sprintSkill:e.target.value});careerRenderSprint();};$("#careerSprintSave").onclick=()=>{careerWrite({sprintSkill:selected,sprintState:{...state,[selected]:$("#careerSprintStatus").value},sprintConfidence:{...(careerRead().sprintConfidence||{}),[selected]:Number($("#careerSprintConfidence").value)},sprintUpdated:Date.now()});careerUpdateMetrics();toast("Skill sprint progress saved on this device.");};
}
function careerBuildQuestions(){const r=careerState.analysis||careerRead().analysis;const role=r?.role||"your target role";const skills=r?.missing?.length?r.missing:r?.matched||[];careerState.questions=[{type:"technical",q:`Explain a core concept in ${skills[0]||role}. How would you apply it in a real project?`},{type:"project",q:"Choose one project from your resume. What problem did it solve, what did you personally build and what trade-offs did you make?"},{type:"behavioural",q:"Tell me about a time you received difficult feedback. What did you change afterwards?"},{type:"situational",q:`If a task in a ${role} project had an unclear requirement and a tight deadline, how would you clarify and prioritise it?`},{type:"technical",q:`How would you demonstrate practical ability in ${skills[1]||skills[0]||"a key role skill"} without overstating your experience?`}];careerState.questionIndex=0;careerShowQuestion();}
function careerShowQuestion(){const q=careerState.questions[careerState.questionIndex]||{type:"project",q:"Tell me about a project you are proud of."};$("#careerInterviewCard").querySelector(".career-question-number").textContent=`QUESTION ${String(careerState.questionIndex+1).padStart(2,"0")} · ${q.type.toUpperCase()}`;$("#careerInterviewCard").querySelector("h3").textContent=q.q;$("#careerInterviewFeedback").textContent="";}
function careerUpdateMetrics(){const saved=careerRead(),r=careerState.analysis||saved.analysis;$("#careerMetricMatch").textContent=r?.score==null?"—":`${r.score}%`;$("#careerMetricGaps").textContent=String((r?.missing?.length||0)+(r?.partial?.length||0));$("#careerMetricApps").textContent=String((saved.applications||[]).length);const sprint=saved.sprintState||{};$("#careerMetricStreak").textContent=`${Object.values(sprint).filter(x=>x!=="learning").length} skills`;careerRenderDashboardProgress(saved,r);}
function careerRenderDashboardProgress(saved=careerRead(),r=careerState.analysis||saved.analysis){const box=$("#careerProgressBoard");if(!box)return;const sections=r?.sections||[],resumePct=sections.length?Math.round(sections.filter(x=>x.found).length/sections.length*100):0,days=careerState.days||7,roadmapPct=Math.min(100,Math.round((saved.roadmapDone||[]).length/days*100)),interviews=saved.interviewReviews||0,portfolio=(saved.portfolioChecks||[]).length,items=[{label:"Resume sections",value:r?`${sections.filter(x=>x.found).length}/${sections.length}`:"Not analysed",pct:resumePct},{label:"Learning roadmap",value:`${roadmapPct}%`,pct:roadmapPct},{label:"Interview practice",value:`${interviews} reviews`,pct:Math.min(100,interviews*20)},{label:"Portfolio readiness",value:`${portfolio}/8`,pct:Math.round(portfolio/8*100)}];box.innerHTML=items.map(x=>`<article><span>${x.label}</span><b>${x.value}</b><i><em style="width:${x.pct}%"></em></i></article>`).join("");}
function careerRenderApplications(){const saved=careerRead(),list=$("#careerApplicationsList");if(!list)return;const q=($("#careerApplicationSearch")?.value||"").toLowerCase(),filter=$("#careerApplicationFilter")?.value||"all";const rows=(saved.applications||[]).filter(x=>(filter==="all"||x.status===filter)&&`${x.company} ${x.title}`.toLowerCase().includes(q));list.innerHTML=rows.map(x=>`<article class="career-application-card"><div><span class="career-application-status">${esc(x.status)}</span><h3>${esc(x.title)}</h3><b>${esc(x.company)}</b><p>${x.deadline?`Deadline ${esc(x.deadline)}`:"No deadline"}${x.followup?` · Follow up ${esc(x.followup)}`:""}${x.interviewDate?` · Interview ${esc(x.interviewDate)}`:""}</p><small>${esc(x.notes||"No notes")}</small><label class="career-app-status-edit">Update status <select data-career-app-status="${esc(x.id)}">${["Interested","Applied","Assessment","Interview","Offer","Rejected","Withdrawn"].map(st=>`<option ${x.status===st?"selected":""}>${st}</option>`).join("")}</select></label><small>${(x.history||[]).length} status event(s) recorded</small></div><button type="button" data-career-delete-app="${esc(x.id)}" aria-label="Delete application">×</button></article>`).join("")||'<div class="career-empty-state"><b>No applications yet.</b><p>Add an opportunity above to keep your search organised.</p></div>';list.querySelectorAll("[data-career-delete-app]").forEach(b=>b.onclick=()=>{careerWrite({applications:(careerRead().applications||[]).filter(x=>x.id!==b.dataset.careerDeleteApp)});careerRenderApplications();careerUpdateMetrics();});list.querySelectorAll("[data-career-app-status]").forEach(sel=>sel.onchange=()=>{const apps=careerRead().applications||[];const row=apps.find(x=>x.id===sel.dataset.careerAppStatus);if(row){row.status=sel.value;row.history=[...(row.history||[]),{status:sel.value,at:Date.now()}];careerWrite({applications:apps});careerRenderApplications();careerUpdateMetrics();}});}
function careerStudioDraft(){const type=$("#careerStudioType").value,notes=$("#careerStudioNotes").value.trim(),role=careerState.analysis?.role||$("#careerTargetRole")?.value||"the role";if(notes.length<20){$("#careerStudioOutput").textContent="Add specific, accurate details about your experience and the role first.";return;}const intro=notes.split(/[.!?]/)[0].trim();const drafts={cover:`Dear Hiring Team,\n\nI am writing to express my interest in the ${role} opportunity. ${notes}\n\nI would welcome the opportunity to discuss how my experience and interests align with the role. Thank you for your time and consideration.\n\nSincerely,\n[Your name]`,email:`Subject: Application for ${role}\n\nHello,\n\nI am reaching out regarding the ${role} opportunity. ${notes}\n\nPlease let me know if any additional information would be helpful. Thank you for your consideration.\n\nBest regards,\n[Your name]`,recruiter:`Hello [Recruiter name],\n\nI am interested in ${role}. ${notes}\n\nIf you are the right person to contact, I would appreciate any guidance on the application process. Thank you.`,headline:`[Your current role / student status] | ${role} | [2–3 skills you can evidence]`,about:`I am focused on developing my capabilities in ${role}. ${notes}\n\nI enjoy learning through practical projects and collaborating with others. I am currently interested in opportunities where I can contribute, learn and grow.`,summary:`[Your current status] with experience or project exposure in [verified skills]. ${notes}\n\nInterested in applying these skills to ${role}.`,internship:`Hello,\n\nI would like to apply for the ${role} internship. ${notes}\n\nI have attached my resume for your review and would be grateful for the opportunity to discuss my application.\n\nRegards,\n[Your name]`,project:`[Project name] is a project focused on [problem]. ${notes}\n\nMy contribution: [describe only your own work]. Technologies: [list verified technologies]. Outcome: [add a real, verifiable result].`};$("#careerStudioOutput").textContent=drafts[type]||intro;}
function careerRenderPortfolio(){const saved=careerRead(),checks=["Clear problem statement and intended users","Your individual contribution is explicit","Tech stack and architecture are explained","README includes setup and usage instructions","Screenshots or a short demo are available","Live demo link works (if applicable)","Key decisions, trade-offs and learnings are documented","Project is relevant to the target role"];$("#careerPortfolioChecklist").innerHTML=checks.map((x,i)=>`<label class="career-check-item"><input type="checkbox" data-portfolio-check="${i}" ${(saved.portfolioChecks||[]).includes(i)?"checked":""}><span>${x}</span></label>`).join("");$("#careerPortfolioUrl").value=saved.portfolioUrl||"";$("#careerPortfolioSummary").value=saved.portfolioSummary||"";$("#careerPortfolioChecklist").querySelectorAll("input").forEach(c=>c.onchange=()=>{careerWrite({portfolioChecks:[...$("#careerPortfolioChecklist").querySelectorAll("input:checked")].map(x=>Number(x.dataset.portfolioCheck))});careerUpdateMetrics();});}
function initCareerWorkspace(){
  const userKey=currentUser?.uid||"guest";
  if(careerState.userKey!==userKey){careerState.initialized=false;careerState.userKey=userKey;careerState.analysis=null;careerState.scannedPdf=null;}
  if(careerState.initialized){careerUpdateMetrics();careerRenderApplications();return;}careerState.initialized=true;
  const saved=careerRead();careerState.analysis=saved.analysis||null;if(saved.analysis){$("#careerTargetRole").value=saved.analysis.role||"";careerRenderAnalysis(saved.analysis);}
  $$('[data-career-tab]').forEach(b=>b.onclick=()=>careerSetTab(b.dataset.careerTab));$$('[data-career-tab-jump]').forEach(b=>b.onclick=()=>careerSetTab(b.dataset.careerTabJump));$$('[data-career-scroll]').forEach(b=>b.onclick=()=>{careerSetTab("resume");$("#careerResumeFile").focus();});
  $("#careerResumeFile").onchange=async e=>{const file=e.target.files?.[0];if(!file)return;if(file.type!=="application/pdf"){toast("Please choose a PDF resume.");return;}try{const result=await careerExtractPdf(file);if(result.scanned){careerState.scannedPdf=file;$("#careerRunOcr").hidden=false;$("#careerResumeStatus").textContent="This PDF appears image-based. Run optional OCR (downloads the OCR engine on demand) or paste the extracted text.";}else{$("#careerRunOcr").hidden=true;$("#careerResumeText").value=result.text;$("#careerResumeStatus").textContent=`Extracted text from ${file.name}. Review it before analysis.`;}}catch(error){$("#careerResumeStatus").textContent=error.message;}};
  $("#careerRunOcr").onclick=async()=>{const file=careerState.scannedPdf;if(!file)return;const button=$("#careerRunOcr");button.disabled=true;button.textContent="Preparing OCR…";try{const pdfjs=await import("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs");pdfjs.GlobalWorkerOptions.workerSrc="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs";const pdf=await pdfjs.getDocument({data:await file.arrayBuffer()}).promise;const tess=await import("https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.esm.min.js");const worker=await tess.createWorker("eng");let text="";for(let n=1;n<=Math.min(pdf.numPages,12);n++){button.textContent=`OCR page ${n}/${Math.min(pdf.numPages,12)}…`;const page=await pdf.getPage(n),viewport=page.getViewport({scale:1.5}),canvas=document.createElement("canvas");canvas.width=viewport.width;canvas.height=viewport.height;await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;const result=await worker.recognize(canvas);text+=`\n\n${result.data.text||""}`;canvas.width=1;canvas.height=1;}await worker.terminate();if(!text.trim())throw new Error("OCR did not detect readable text.");$("#careerResumeText").value=text.trim();$("#careerResumeStatus").textContent="OCR finished. Review the extracted text for mistakes before analysis.";button.hidden=true;}catch(error){$("#careerResumeStatus").textContent=`OCR could not finish: ${error.message}. You can paste text instead.`;}finally{button.disabled=false;button.textContent="Run OCR on scanned PDF ↗";}};
  $("#careerAnalyseBtn").onclick=careerAnalyse;
  $("#careerImproveBullet").onclick=()=>{const v=$("#careerBulletInput").value.trim();if(!v){$("#careerBulletFeedback").textContent="Paste a bullet point first.";return;}const verbs={"worked on":"Contributed to","responsible for":"Owned","helped":"Supported","did":"Completed","made":"Built","used":"Applied"};const hit=Object.keys(verbs).find(k=>new RegExp(`^${k}\\b`,"i").test(v));const suggestion=hit?v.replace(new RegExp(`^${hit}`,"i"),verbs[hit]):v;const hasMetric=/\b\d+%?|\b\d+x\b|\$\d+/i.test(v);$("#careerBulletFeedback").innerHTML=`<b>${hit?"Before / after action-verb suggestion":"Review your evidence and clarity"}</b><p><strong>Before:</strong> ${esc(v)}</p><p><strong>Suggested:</strong> ${esc(suggestion)}</p><p>${hasMetric?"A measurable result is present — verify it is accurate.":"No measurable outcome detected. Add a real metric only if you can support it."}</p><small>The suggestion changes wording only; verify it accurately describes your contribution.</small>`;};
  $("#careerAtsCheck").onclick=()=>{const t=$("#careerResumeText").value;const sections=["education","experience","projects","skills","certifications"];const found=sections.filter(x=>new RegExp(`\\b${x}\\b`,"i").test(t));const words=t.toLowerCase().match(/\b[a-z]{4,}\b/g)||[];const repeated=Object.entries(words.reduce((a,w)=>(a[w]=(a[w]||0)+1,a),{})).filter(([,n])=>n>=5).map(([w,n])=>`${w} (${n}×)`);$("#careerAtsFeedback").innerHTML=`<b>Section signals: ${found.length}/${sections.length}</b><p>${found.map(esc).join(" · ")||"No standard section headings detected"}</p><p>${repeated.length?`Repeated words to review: ${repeated.map(esc).join(", ")}`:"No obvious repeated-word pattern detected."}</p><small>Heuristic check only. It does not guarantee ATS compatibility.</small>`;};
  $$('[data-career-days]').forEach(b=>b.onclick=()=>{careerState.days=Number(b.dataset.careerDays);$$('[data-career-days]').forEach(x=>x.classList.toggle("active",x===b));careerRenderRoadmap();});
  $("#careerInterviewType").onchange=()=>{const type=$("#careerInterviewType").value;careerState.questionIndex=careerState.questions.findIndex(q=>type==="all"||q.type===type);if(careerState.questionIndex<0)careerState.questionIndex=0;careerShowQuestion();};$("#careerNewQuestion").onclick=()=>{careerState.questionIndex=(careerState.questionIndex+1)%Math.max(1,careerState.questions.length);careerShowQuestion();};$("#careerFollowupQuestion").onclick=()=>{const q=careerState.questions[careerState.questionIndex]||{q:"Tell me about a project you are proud of."};$("#careerInterviewCard").querySelector("h3").textContent=`Follow-up: ${q.q} What would you do differently if you repeated this work, and why?`;$("#careerInterviewFeedback").textContent="Follow-ups test reflection, ownership and depth. Use a real example.";};
  $("#careerReviewAnswer").onclick=()=>{const a=$("#careerInterviewAnswer").value.trim();const terms=["situation","task","action","result"],missing=terms.filter(x=>!new RegExp(`\\b${x}\\b`,"i").test(a));$("#careerInterviewFeedback").innerHTML=a.length<80?"Add a little more detail. Explain your own contribution and the result.":`<b>Answer structure review</b><p>${missing.length?`Consider making these STAR elements explicit: ${missing.join(", ")}.`:"Your answer mentions all STAR elements; check that each is supported by a concrete example."}</p><p>Keep the response specific, distinguish your contribution from the team's, and avoid unsupported metrics.</p>`;careerWrite({interviewReviews:(careerRead().interviewReviews||0)+1});careerUpdateMetrics();};
  $("#careerGenerateDraft").onclick=careerStudioDraft;
  $("#careerSavePortfolio").onclick=()=>{careerWrite({portfolioUrl:$("#careerPortfolioUrl").value.trim(),portfolioSummary:$("#careerPortfolioSummary").value.trim(),portfolioChecks:[...$("#careerPortfolioChecklist").querySelectorAll("input:checked")].map(x=>Number(x.dataset.portfolioCheck))});careerUpdateMetrics();toast("Portfolio audit saved on this device.");};careerRenderPortfolio();
  $("#careerApplicationForm").onsubmit=e=>{e.preventDefault();const saved=careerRead(),apps=saved.applications||[];apps.unshift({id:crypto.randomUUID(),company:$("#careerCompany").value.trim(),title:$("#careerJobTitle").value.trim(),status:$("#careerApplicationStatus").value,date:$("#careerApplicationDate").value,deadline:$("#careerDeadline").value,followup:$("#careerFollowup").value,interviewDate:$("#careerInterviewDate").value,recruiter:$("#careerRecruiter").value.trim(),notes:$("#careerApplicationNotes").value.trim(),history:[{status:$("#careerApplicationStatus").value,at:Date.now()}]});careerWrite({applications:apps});e.target.reset();careerRenderApplications();careerUpdateMetrics();};$("#careerApplicationSearch").oninput=careerRenderApplications;$("#careerApplicationFilter").onchange=careerRenderApplications;
  $("#careerCopilotOpen").onclick=()=>{$("#careerCopilotPanel").hidden=false;$("#careerCopilotInput").focus();};$("#careerCopilotClose").onclick=()=>$("#careerCopilotPanel").hidden=true;
  let careerCopilotConversationId = null;
  $("#careerCopilotForm").onsubmit=async e=>{e.preventDefault();if(!requireAccount())return;const input=$("#careerCopilotInput"),message=input.value.trim();if(!message)return;const box=$("#careerCopilotMessages"),user=document.createElement("p");user.className="career-copilot-user";user.textContent=message;box.append(user);input.value="";const wait=document.createElement("p");wait.className="career-copilot-wait";wait.textContent="Agent37 is thinking…";box.append(wait);box.scrollTop=box.scrollHeight;try{const token=await currentUser.getIdToken();if(!careerCopilotConversationId){const ref=doc(collection(db,"aiConversations"));await setDoc(ref,{ownerUid:currentUser.uid,title:"Career Match · Agent37 Copilot",preview:"Career coaching conversation",mode:"chat",agentSessionId:"",createdAt:serverTimestamp(),updatedAt:serverTimestamp()});careerCopilotConversationId=ref.id;}const analysis=careerState.analysis||careerRead().analysis||{};const context={role:analysis.role||"not selected",matched:(analysis.matched||[]).slice(0,12),missing:(analysis.missing||[]).slice(0,12),evidence:(analysis.evidence||[]).slice(0,5).map(x=>({skill:x.skill,evidence:String(x.evidence||"").slice(0,100),priority:x.priority}))};const copilotMessage=`Career Match context (user-provided resume/JD analysis): ${JSON.stringify(context)}\nDo not infer proficiency from a keyword mention. Do not invent facts or external resource URLs. User question: ${message.slice(0,1800)}`;const r=await fetch("/api/agent37/chat",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},body:JSON.stringify({conversationId:careerCopilotConversationId,mode:"chat",page:"career",message:copilotMessage})});const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error||`Agent37 request failed (${r.status}).`);wait.textContent=data.reply||"Agent37 returned an empty response.";}catch(err){wait.textContent=`Agent37 is unavailable: ${err.message} You can retry when the service is available.`;wait.classList.add("is-error");}box.scrollTop=box.scrollHeight;};
  careerBuildQuestions();careerRenderRoadmap();careerRenderSprint();careerRenderApplications();careerUpdateMetrics();
}


function initAdvancedUI(){
  applyAppPrefs();loadSettingsUI();
  $("#refreshTechNews")?.addEventListener("click",()=>void loadTechNews());
  $("#techNewsSearch")?.addEventListener("input",renderTechNews);
  $$('[data-news-tab]').forEach(b=>b.addEventListener("click",()=>{techNewsTab=b.dataset.newsTab;$$('[data-news-tab]').forEach(x=>x.classList.toggle("active",x===b));renderTechNews();}));
  $("#notificationBell").onclick=()=>navigateToRoute("notifications");
  $("#notificationSettingsBtn").onclick=()=>{navigateToRoute("settings");setTimeout(()=>showSettingsTab("notifications"),100);};
  $("#openNotificationPreferences").onclick=$("#notificationSettingsBtn").onclick;
  $("#markAllReadBtn").onclick=async()=>{if(!requireAccount())return;await Promise.all(currentConversations.map(c=>markConversationRead(c.id)));toast("Your conversation activity is marked as read.");};
  $("#saveSettingsBtn").onclick=saveAppPrefs;["#settingTheme","#settingMotion","#settingFontFamily","#settingTextSize","#prefReduceMotion"].forEach(sel=>$(sel).addEventListener("change",()=>{const p=readAppPrefs();p.theme=$("#settingTheme").value;p.motion=$("#settingMotion").value;p.textSize=$("#settingTextSize").value;p.fontFamily=$("#settingFontFamily").value;p.reduceMotion=$("#prefReduceMotion").checked;localStorage.setItem("hackverse-app-preferences",JSON.stringify({...p}));if(p.theme)localStorage.setItem("hackverse-theme",p.theme);applyAppPrefs();}));
  $("#privacyEditProfile").onclick=$("#settingsEditProfile").onclick=()=>currentUser?openProfileEditor(false):openAuth();
  $("#settingsSignOut").onclick=()=>currentUser&&signOut(auth).then(()=>toast("Signed out.")).catch(e=>toast(friendlyError(e)));
  $("#settingProfileVisibility").addEventListener("change",async e=>{
    if(!requireAccount())return;
    const base=publicProfile||privateProfile?.profileData;
    if(!base){toast("Complete your profile first.");return;}
    const nextVisibility=e.target.value;
    const publication=evaluateProfilePublication({visibility:nextVisibility,displayName:base.displayName,username:base.username});
    if(nextVisibility==="public"&&!publication.canPublish){e.target.value=base.profileVisibility||"private";toast("Add your name and a valid username to publish your profile in Builders.");return;}
    const next={...base,profileVisibility:nextVisibility};
    try{
      await setDoc(doc(db,"users",currentUser.uid),{profileVisibility:nextVisibility,profileData:next,updatedAt:serverTimestamp()},{merge:true});
      const publicRef=doc(db,"publicProfiles",currentUser.uid);
      if(nextVisibility==="public"){
        await setDoc(publicRef,next,{merge:true});
        const verify=await getDoc(publicRef);
        if(!verify.exists()||verify.data()?.profileVisibility!=="public")throw new Error("The public Builder profile could not be confirmed. Check publicProfiles database permissions.");
      }else await deleteDoc(publicRef);
      privateProfile={...(privateProfile||{}),profileVisibility:nextVisibility,profileData:next};
      publicProfile=next;
      await syncSocialProfile(next);
      renderMyProfile(); searchPeople(); toast("Profile visibility updated.");
    }catch(error){e.target.value=base.profileVisibility||"private";toast(friendlyError(error));}
  });
  $$('[data-settings-tab]').forEach(b=>b.onclick=()=>showSettingsTab(b.dataset.settingsTab));
  $("#navTourBtn").onclick=()=>{ $("#navMoreMenu").hidden=true; $("#navMoreBtn").setAttribute("aria-expanded","false"); startWebsiteTour(); };$("#settingsTourBtn").onclick=startWebsiteTour;$("#tourSkipBtn").onclick=endWebsiteTour;$("#tourBackBtn").onclick=()=>renderTourStep(activeTourIndex-1);$("#tourNextBtn").onclick=()=>activeTourIndex===tourSteps.length-1?endWebsiteTour():renderTourStep(activeTourIndex+1);
  $("#newDirectChatBtn").onclick=()=>{chatReturnRoute="people";navigateToRoute("people");setTimeout(()=>{const grid=$("#peopleGrid");if(grid){grid.hidden=false;$("#viewMembersBtn").textContent="Hide members";$("#viewMembersBtn").setAttribute("aria-expanded","true");searchPeople();}},0);};$("#chatMenuBtn").onclick=openChatActions;
  $$('[data-chat-filter]').forEach(b=>b.onclick=()=>{activeChatFilter=b.dataset.chatFilter;$$('[data-chat-filter]').forEach(x=>x.classList.toggle("active",x===b));renderConversationList(currentConversations);});
  $("#chatSearchToggle").onclick=()=>{$("#messageSearchWrap").hidden=!$("#messageSearchWrap").hidden;if(!$("#messageSearchWrap").hidden)$("#messageSearch").focus();};$("#chatDetailsBtn").onclick=openChatIdentity;
  $("#cancelReply").onclick=()=>{replyingToMessageId=null;updateReplyPreview();};
  $("#chatFileInput").addEventListener("change",e=>handleChatFile(e.target.files?.[0]));$("#attachFileBtn").onclick=()=>activeConversationId?$("#chatFileInput").click():toast("Choose a conversation first.");
  $("#voiceRecordBtn").onclick=toggleVoiceRecording;
  $("#emojiToggle").onclick=()=>$("#emojiTray").hidden=!$("#emojiTray").hidden;
  $$("#emojiTray button").forEach(b=>b.onclick=()=>{const input=$("#messageText"),start=input.selectionStart,end=input.selectionEnd;input.value=input.value.slice(0,start)+b.textContent+input.value.slice(end);input.focus();input.selectionStart=input.selectionEnd=start+b.textContent.length;$("#emojiTray").hidden=true;});
  $("#messageText").addEventListener("input",()=>{if($("#messageText").value.trim())publishTyping();});
  $("#messageText").addEventListener("keydown",event=>{
    if(event.key==="Enter"&&!event.shiftKey&&!event.isComposing){event.preventDefault();$("#messageForm").requestSubmit();}
  });
}

let lastRouteKey = "";

// Tech news reader: Hacker News public API, with local category/search/bookmark controls and multi-destination sharing.
let techNewsItems=[], techNewsTab="latest", techNewsLoading=false;
const NEWS_API="https://hacker-news.firebaseio.com/v0";
const newsSavedKey="hackverse-tech-news-saved";
function readSavedNews(){try{return JSON.parse(localStorage.getItem(newsSavedKey)||"[]")}catch{return []}}
function newsMatches(item,tab){const t=(item.title||"").toLowerCase(), d=(item.text||"").toLowerCase();const full=t+" "+d; if(tab==="ai")return /\b(ai|artificial intelligence|llm|machine learning|openai|anthropic|gemini|deepmind)\b/.test(full);if(tab==="security")return /\b(security|cyber|vulnerab|hack|privacy|breach|malware|exploit)\b/.test(full);if(tab==="webdev")return /\b(developer|programming|javascript|typescript|web|browser|github|framework|api|open source|linux|software)\b/.test(full);return true;}
function renderTechNews(){const grid=$("#techNewsGrid"),status=$("#techNewsStatus");if(!grid)return;const saved=readSavedNews();let rows=techNewsTab==="saved"?techNewsItems.filter(i=>saved.includes(i.id)):techNewsItems.filter(i=>newsMatches(i,techNewsTab));const q=($("#techNewsSearch")?.value||"").trim().toLowerCase();if(q)rows=rows.filter(i=>(i.title||"").toLowerCase().includes(q));status.textContent=`${rows.length} stories · ${techNewsTab==="saved"?"saved locally":"from Hacker News"}`;grid.innerHTML=rows.map(item=>{const title=esc(item.title||"Untitled story"),source=esc(new URL(item.url||"https://news.ycombinator.com").hostname.replace(/^www\./,""));const savedNow=saved.includes(item.id);return `<article class="tech-news-card"><div class="tech-news-card-top"><span class="tech-news-source">${source}</span><span class="tech-news-score">▲ ${Number(item.score||0)}</span></div><h3>${title}</h3><p>${esc(item.by||"Hacker News community")} · ${item.time?esc(new Date(item.time*1000).toLocaleString()):"Recently"} · ${Number(item.descendants||0)} comments</p><div class="tech-news-actions"><a class="btn btn-primary btn-small" href="${esc(validUrl(item.url)||`https://news.ycombinator.com/item?id=${item.id}`)}" target="_blank" rel="noopener">Read story ↗</a><button class="btn btn-outline btn-small" data-news-save="${item.id}">${savedNow?"★ Saved":"☆ Save"}</button><button class="btn btn-outline btn-small" data-news-share="${item.id}">↗ Share</button></div></article>`}).join("")||'<div class="empty-note">No stories match this filter. Try another tab or search.</div>';grid.querySelectorAll("[data-news-save]").forEach(b=>b.onclick=()=>{const ids=readSavedNews(),id=Number(b.dataset.newsSave);localStorage.setItem(newsSavedKey,JSON.stringify(ids.includes(id)?ids.filter(x=>x!==id):[id,...ids]));renderTechNews();});grid.querySelectorAll("[data-news-share]").forEach(b=>b.onclick=()=>shareTechNews(Number(b.dataset.newsShare)));}
async function loadTechNews(){if(techNewsLoading)return;techNewsLoading=true;const status=$("#techNewsStatus"),grid=$("#techNewsGrid");if(status)status.textContent="Refreshing technology stories…";try{const ids=await fetch(`${NEWS_API}/topstories.json`).then(r=>{if(!r.ok)throw Error("Feed unavailable");return r.json()});const stories=await Promise.all(ids.slice(0,45).map(id=>fetch(`${NEWS_API}/item/${id}.json`).then(r=>r.ok?r.json():null).catch(()=>null)));techNewsItems=stories.filter(x=>x&&x.title&&x.url);renderTechNews();}catch(e){if(status)status.textContent="Could not refresh the live feed. Check your connection and try again.";if(grid)grid.innerHTML='<div class="empty-note">The news feed could not be loaded. Use Refresh to retry.</div>';console.warn("Tech news loading",e);}finally{techNewsLoading=false;}}
function shareTechNews(id){const item=techNewsItems.find(x=>x.id===id);if(!item)return;const url=item.url||`https://news.ycombinator.com/item?id=${id}`,text=`${item.title}\n${url}`;const shareUrl=`https://wa.me/?text=${encodeURIComponent(text)}`;const modal=document.createElement("div");modal.className="modal-backdrop share-picker-backdrop";modal.innerHTML=`<section class="modal share-picker-modal"><button class="modal-close" type="button">×</button><div class="eyebrow">SHARE TECH NEWS</div><h2>${esc(item.title)}</h2><p class="muted">Share this story anywhere or send it to a HackTheta chat.</p><div class="share-action-list"><a class="share-action-option" href="${esc(shareUrl)}" target="_blank" rel="noopener"><span><b>WhatsApp</b><small>Send to a contact</small></span>↗</a><button class="share-action-option" data-news-native><span><b>Other apps</b><small>Open your device share menu</small></span>⇧</button><button class="share-action-option" data-news-copy><span><b>Copy story link</b><small>Copy title and source URL</small></span>⧉</button></div></section>`;document.body.append(modal);modal.querySelector(".modal-close").onclick=()=>modal.remove();modal.onclick=e=>{if(e.target===modal)modal.remove()};modal.querySelector("[data-news-native]").onclick=()=>{modal.remove();if(navigator.share)navigator.share({title:item.title,url,text:item.title}).catch(()=>{});else navigator.clipboard?.writeText(text).then(()=>toast("Story copied."));};modal.querySelector("[data-news-copy]").onclick=()=>navigator.clipboard.writeText(text).then(()=>{toast("Story copied.");modal.remove()}).catch(()=>toast("Clipboard blocked"));}


function handleRoute({ force = false } = {}) {
  // Unknown paths fall back to home with a clean URL instead of staying on a broken address.
  if (!isAppRoutePath(location.pathname)) history.replaceState({}, "", "/");
  const pathname = location.pathname.replace(/\/+$/, "") || "/";
  const profileMatch = pathname.match(/^\/@([A-Za-z0-9_]{3,24})$/);
  const postMatch = pathname.match(/^\/post\/([0-9a-f-]{36})$/i);
  const view = profileMatch ? "public-profile" : postMatch ? "post-detail" : currentRouteName();
  if (view !== "opportunities") stopExploreArtworkRotation();
  const aiPanel = $("#aiPanel"), wishMount = $("#aiWishMount"), aiAssistant = $("#aiAssistant");
  if (view === "aiwish") {
    if (aiPanel.parentElement !== wishMount) wishMount.append(aiPanel);
    aiPanel.classList.add("ai-panel-page"); aiPanel.hidden = false; aiAssistant.classList.add("ai-on-wish-page");
    setAiMode("wish"); updateAiAccessUI(); setAiHistoryOpen(false);
  } else {
    if (aiPanel.parentElement !== aiAssistant) aiAssistant.append(aiPanel);
    aiPanel.classList.remove("ai-panel-page"); aiPanel.hidden = true; aiAssistant.classList.remove("ai-on-wish-page");
    setAiHistoryOpen(false); setAiMode("chat");
  }
  const needsInbox = view === "messages" || view === "notifications";
  if (needsInbox && currentUser && !stopInboxListener) beginInboxListener();
  else if (!needsInbox && stopInboxListener) { stopInboxListener(); stopInboxListener = null; }
  if (view !== "messages") {
    if (stopMessageListener) { stopMessageListener(); stopMessageListener = null; }
    if (stopTypingListener) { stopTypingListener(); stopTypingListener = null; }
  } else if (activeConversation && activeConversationId && !stopMessageListener) selectConversation(activeConversation);

  // Auth events call handleRoute several times for the same page. Only the first call for a
  // page/user combination reloads data, animates and scrolls; later calls just sync visibility.
  const routeKey = `${pathname}|${currentUser?.uid || ""}`;
  const freshRoute = force || routeKey !== lastRouteKey;
  lastRouteKey = routeKey;
  const requiresMember = !["home", "opportunities"].includes(view);
  const blocked = requiresMember && !currentUser;
  $("#routeAccessGate").hidden = !blocked;
  $$('[data-view]').forEach(el => {
    if (el.id === "discoveryAdminPanel") { el.hidden = blocked || !(view === "home" && isAdminUser); return; }
    el.hidden = blocked || el.dataset.view !== view;
    if (!el.hidden && freshRoute) {
      el.classList.remove("hv-route-enter");
      requestAnimationFrame(() => {
        if (!el.hidden) {
          el.classList.add("hv-route-enter");
          el.addEventListener("animationend", () => el.classList.remove("hv-route-enter"), { once: true });
        }
      });
    }
  });
  if (blocked) { aiPanel.hidden = true; aiAssistant.classList.remove("ai-on-wish-page"); }
  $$('[data-route]').forEach(a => a.classList.toggle("active", a.dataset.route === view));
  const nav = document.querySelector(".desktop-nav");
  nav?.classList.remove("mobile-open");
  $("#menuToggle")?.setAttribute("aria-expanded", "false");
  $("#menuToggle")?.setAttribute("aria-label", "Open navigation");
  $("#navMoreMenu").hidden = true;
  $("#navMoreBtn").setAttribute("aria-expanded", "false");
  const hasMoreActiveRoute = Boolean($("#navMoreMenu [data-route].active"));
  $("#navMoreBtn")?.classList.toggle("active", hasMoreActiveRoute);
  const titles = { career: "Career Match", "pitch-arena": "AI Pitch Arena", home: "HackTheta", news: "Tech News", posts: "Community posts", feed: "Builder feed", opportunities: "Explore opportunities", people: "Builders", messages: "Messages", leaderboard: "Leaderboard", aiwish: "AI Wish", profile: "Your profile", saved: "Saved opportunities", reports: "Safety & reports", notifications: "Activity", settings: "Settings", "public-profile": "Builder profile", "post-detail": "Post" };
  document.title = `${titles[view] || "HackTheta"} — HackTheta`;
  if (freshRoute) window.scrollTo({ top: 0, behavior: "auto" });
  if (blocked || !freshRoute) return;
  if (view === "opportunities") {
    updateEventAccessUI();
    if (opportunityIndexReady) setExploreLoading("ready");
    else if (eventsLoadInProgress) setExploreLoading("loading", "Preparing your opportunity index", "The complete public catalogue is being loaded before filters become available.");
    else void loadEvents();
    if (opportunityIndexReady) renderEvents();
  }
  if (view === "leaderboard") { activeLeaderboardCategory = "all"; $$(`[data-leaderboard-category]`).forEach(button => button.classList.toggle("active", button.dataset.leaderboardCategory === "all")); void loadLeaderboard("all"); }
  if (view === "feed") void loadBuilderFeed();
  if (view === "posts") void loadSocialFeed({ reset: true });
  if (view === "news") void loadTechNews();
  if (view === "public-profile" && profileMatch) void loadPublicProfilePage(profileMatch[1]);
  if (view === "post-detail" && postMatch) void loadSocialPostDetail(postMatch[1]);
  if (view === "reports") { updateReportFields(); void loadMyReports(); if (isAdminUser) void loadAdminReports(); }
  if (view === "profile") { if (currentUser) { void loadHackathonHistory(); if (!profileStats) void loadProfileStats(); if (!builderPosts.length) void loadBuilderFeed(); } }
  if (view === "saved") renderSaved();
  if (view === "people" && currentUser) searchPeople();
  if (view === "notifications") { renderNotificationCenter(); void loadSocialNotifications(); }
  if (view === "settings") loadSettingsUI();
  if (view === "career") initCareerWorkspace();
  if (view === "pitch-arena") void loadPitchArena();
}

let activeLeaderboardCategory = "all";
async function loadLeaderboard(category = activeLeaderboardCategory) {
  activeLeaderboardCategory = ["all","builds","community","hackathons"].includes(category) ? category : "all";
  const list = $("#leaderboardList");
  const panel = $("#leaderboardPanel");
  if (panel) panel.hidden = false;
  if (!list) return;
  list.innerHTML = '<div class="leaderboard-loading"><span class="loader-ring loader-ring-a"></span><b>Loading verified builder points…</b></div>';
  try {
    const result = await socialRequest("leaderboard", { category: activeLeaderboardCategory });
    const rows = result.rows || [];
    if (!rows.length) { list.innerHTML = '<div class="empty-note">No public builder scores are available yet. Publish a build, contribute to the community or add your hackathon achievements.</div>'; return; }
    list.innerHTML = rows.map(row => `<button type="button" class="leaderboard-row ${Number(row.leaderboard_rank) <= 3 ? "is-top-three" : ""}" data-leaderboard-profile="${esc(row.username)}"><span class="leaderboard-rank">${Number(row.leaderboard_rank) < 10 ? `0${Number(row.leaderboard_rank)}` : Number(row.leaderboard_rank)}</span><span class="leaderboard-avatar">${row.avatar_url ? `<img src="${esc(validUrl(row.avatar_url))}" alt="" loading="lazy">` : esc((row.display_name || "B").trim().slice(0,1).toUpperCase())}</span><span class="leaderboard-person"><b>${esc(row.display_name || row.username)}</b><small>@${esc(row.username)} · ${Number(row.builds||0)} builds · ${Number(row.hackathons||0)} hackathons</small></span><span class="leaderboard-score"><b>${Number(row.category_score||0).toLocaleString()}</b><small>POINTS</small></span></button>`).join("");
    list.querySelectorAll("[data-leaderboard-profile]").forEach(button => button.addEventListener("click", () => navigateToProfile(button.dataset.leaderboardProfile)));
  } catch (error) {
    const rawMessage = String(error?.message || "");
    const message = /get_hacktheta_leaderboard|function.*does not exist|schema cache|PGRST202/i.test(rawMessage)
      ? 'Leaderboard setup is incomplete. Run supabase-leaderboard-v24.sql in the Supabase SQL Editor, then reload this page.'
      : /Failed to fetch|NetworkError|fetch failed/i.test(rawMessage)
        ? 'The community service could not be reached. Check the Vercel API deployment and SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY environment variables, then retry.'
        : rawMessage || 'The leaderboard could not be loaded. Please retry.';
    list.innerHTML = `<div class="empty-note">${esc(message)}</div>`;
  }
}

function bindUI() {
  $$('[data-leaderboard-category]').forEach(button => button.addEventListener("click", () => {
    activeLeaderboardCategory = button.dataset.leaderboardCategory;
    $$('[data-leaderboard-category]').forEach(item => item.classList.toggle("active", item === button));
    void loadLeaderboard(activeLeaderboardCategory);
  }));
  $("#settingShowNetworkCounts")?.addEventListener("change", event => void saveNetworkCountPrivacy(event.target.checked));
  const bootSplash = $("#hvBootSplash");
  if (bootSplash) {
    let pageReady = document.readyState === "complete";
    let minimumElapsed = false;
    let dismissed = false;
    const dismissSplash = (force = false) => {
      if ((!pageReady || !minimumElapsed) && !force) return;
      if (dismissed || !bootSplash.isConnected) return;
      dismissed = true;
      bootSplash.classList.add("is-hidden");
      window.setTimeout(() => bootSplash.remove(), 320);
    };
    const forceRevealOnResume = () => {
      pageReady = true; minimumElapsed = true;
      // A background-tab timer may be throttled. Remove the overlay directly so
      // it can never leave a black screen over an otherwise restored app.
      if (bootSplash.isConnected) { dismissed = true; bootSplash.remove(); }
    };
    if (!pageReady) window.addEventListener("load", () => { pageReady = true; dismissSplash(); }, { once: true });
    window.addEventListener("pageshow", forceRevealOnResume);
    document.addEventListener("visibilitychange", () => { if (!document.hidden && document.readyState === "complete") forceRevealOnResume(); });
    window.setTimeout(() => { minimumElapsed = true; dismissSplash(); }, 180);
    // A background tab may throttle the normal timer; the resume hooks above
    // always remove the splash once the page is visible again.
    window.setTimeout(() => { pageReady = true; minimumElapsed = true; dismissSplash(); }, 1000);
  }

  document.addEventListener("click", event => {
    const link = event.target.closest("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.target === "_blank" || link.hasAttribute("download")) return;
    const rawHref = link.getAttribute("href") || "";
    if (rawHref.startsWith("mailto:") || rawHref.startsWith("tel:") || rawHref.startsWith("javascript:")) return;
    let target;
    try { target = new URL(link.href, location.href); } catch { return; }
    if (target.origin !== location.origin || !isAppRoutePath(target.pathname)) return;
    event.preventDefault();
    navigateToRoute(target.pathname + target.search);
  });
  document.addEventListener("visibilitychange",()=>{
    if (document.hidden || !activeConversationId || !currentMessages.some(m=>m.attachment?.storagePath)) return;
    if (Date.now() - lastChatAttachmentHydratedAt < 60 * 1000) return;
    lastChatAttachmentHydratedAt = Date.now();
    void hydrateChatAttachmentUrls(activeConversationId,currentMessages);
  });
  $("#year").textContent = new Date().getFullYear();
  initAdvancedUI();
  $("#appDialogClose").onclick=closeInAppDialog;
  $("#appDialog").addEventListener("click",event=>{if(event.target.id==="appDialog")closeInAppDialog();});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!$("#appDialog").hidden)closeInAppDialog();});
  $("#authButton").onclick = () => currentUser ? signOut(auth).then(() => toast("Signed out.")) : openAuth();
  $$('[data-open-auth]').forEach(button => button.addEventListener("click", () => openAuth()));
  $("#accountButton").onclick = () => currentUser ? navigateToRoute("profile") : openAuth("signup");
  $("#ctaJoin").onclick = () => currentUser ? navigateToRoute("profile") : openAuth("signup");
  $("#profileStartBtn").onclick = () => currentUser ? openProfileEditor(false) : openAuth("signup");
  $("#editProfileBtn").onclick = () => currentUser ? openProfileEditor(false) : openAuth("signup");
  $("#viewPublicProfileBtn")?.addEventListener("click", () => {
    if (!currentUser || !publicProfile?.username) { toast("Create your builder profile first."); return; }
    navigateToRoute(`/@${encodeURIComponent(publicProfile.username)}?preview=public`);
  });
  $("#editProfileFromPeople").onclick = () => currentUser ? openProfileEditor(false) : openAuth("signup");
  $("#authForm").addEventListener("submit", authSubmit);
  $("#authModeToggle").onclick = () => setAuthMode(authMode === "signin" ? "signup" : "signin");
  $("#googleSignIn").onclick = googleSignIn; $("#resetPassword").onclick = resetPassword;
  $("#profileForm").addEventListener("submit", saveProfile);
  $$('input[name="profileVisibilityChoice"]').forEach(input => input.addEventListener("change", () => syncProfileVisibilityChoices(input.value)));
  $("#profileAvatarFile").addEventListener("change",e=>uploadProfileAvatar(e.target.files?.[0]));
  $("#removeProfileAvatarBtn").onclick=()=>{$("#profileAvatar").value="";$("#profileAvatarFile").value="";$("#profileAvatarPreviewWrap").hidden=true;toast("Profile photo removed from the draft. Save your profile to apply.");};
  $("#profileSignOutBtn").onclick = () => signOut(auth).then(() => { hideModal("profileModal"); profileIsMandatory = false; toast("Signed out."); }).catch(error => toast(friendlyError(error)));
  $("#newGroupBtn").onclick = () => { if(requireAccount()){ selectedGroupMembers.clear(); refreshSelectedGroupMembers(); $("#groupForm").reset(); $("#groupMemberResults").innerHTML="<p class=muted>Search public builder profiles to add teammates.</p>"; showModal("groupModal"); } };
  $("#groupMemberSearch").addEventListener("input", searchGroupPicker);
  $("#smartTeamBtn").onclick = () => requireAccount() && showModal("teamBuilderModal");
  $("#teamBuilderForm").addEventListener("submit",runSmartTeamMatch);
  $("#createMatchedTeamBtn").onclick=createMatchedTeam;
  $("#manageGroupSearch").addEventListener("input",searchManageGroupMembers);
  $("#groupManageBtn").onclick=openGroupManager;
  $("#deleteGroupBtn").onclick=deleteCurrentGroup;
  $("#saveGroupInfoBtn").onclick=saveGroupInfo;
  $("#viewMembersBtn").onclick=()=>{const grid=$("#peopleGrid");const open=grid.hidden;grid.hidden=!open;$("#viewMembersBtn").textContent=open?"Hide members":"View members";$("#viewMembersBtn").setAttribute("aria-expanded",String(open));if(open&&currentUser)searchPeople();};
  $("#loadMorePeopleBtn").onclick=()=>searchPeople(true);
  $("#chatTitle").onclick=openChatIdentity;
  $("#conversationSearch").addEventListener("input",()=>renderConversationList(currentConversations));
  $("#messageSearch").addEventListener("input",()=>renderMessages(currentMessages));
  $("#groupForm").addEventListener("submit", createGroup);
  $("#messageForm").addEventListener("submit", sendMessage);
  const backToChatList = () => {
    if(stopMessageListener)stopMessageListener(); if(stopTypingListener)stopTypingListener();
    stopMessageListener=null; stopTypingListener=null; activeConversationId=null; activeConversation=null; currentMessages=[]; replyingToMessageId=null;
    $("#chatActive").hidden=true; $("#chatPlaceholder").hidden=false; $(".chat-workspace")?.classList.remove("has-active-chat");
    const returnRoute = chatReturnRoute; chatReturnRoute = null;
    if (returnRoute) { navigateToRoute(returnRoute); return; }
    renderConversationList(currentConversations);
  };
  $("#chatMobileBackBtn").onclick=backToChatList;
  $("#postDetailBack")?.addEventListener("click",()=>goBackOr("posts"));
  $("#publicProfileBack")?.addEventListener("click",()=>goBackOr("posts"));
  $("#socialPostForm").addEventListener("submit",createSocialPost);
  $("#focusPostComposer").onclick=()=>{if(!requireAccount())return;const form=$("#socialPostForm");form.hidden=false;$("#focusPostComposer").setAttribute("aria-expanded","true");form.scrollIntoView({behavior:"smooth",block:"nearest"});$("#socialPostContent").focus({preventScroll:true});};
  $("#cancelSocialPost").onclick=()=>{$("#socialPostForm").hidden=true;$("#focusPostComposer").setAttribute("aria-expanded","false");};
  $("#refreshSocialFeed").onclick=()=>loadSocialFeed({reset:true});
  $("#socialLoadMore").onclick=()=>loadSocialFeed();
  $("#socialVotersClose").onclick=closeVotersModal;
  $("#socialVotersModal").addEventListener("click", event => {
    if (event.target.id === "socialVotersModal") { closeVotersModal(); return; }
    const typeButton = event.target.closest("[data-voter-type]");
    if (typeButton) { selectVoterType(typeButton.dataset.voterType); return; }
    const profileButton = event.target.closest("[data-voter-profile]");
    if (profileButton) { const username = profileButton.dataset.voterProfile; closeVotersModal(); navigateToProfile(username); return; }
    if (event.target.closest("#socialVoterRetry")) { void loadVoterPage({ reset: true }); }
  });
  $("#socialVoterSearch").addEventListener("input", renderVoterRows);
  $("#socialVoterLoadMore").onclick=()=>loadVoterPage();
  $$('[data-social-feed]').forEach(button=>button.addEventListener("click",()=>{socialFeedType=button.dataset.socialFeed;$$('[data-social-feed]').forEach(x=>x.classList.toggle("active",x===button));loadSocialFeed({reset:true});}));
  $("#communityReportForm").addEventListener("submit",submitCommunityReport);
  $("#reportTargetType").addEventListener("change",updateReportFields);
  $("#createBuilderPostBtn").onclick = openBuilderPostComposer;
  $("#builderPostForm").addEventListener("submit", createBuilderPost);
  $("#builderPostImageFile").addEventListener("change", event => { const file = event.target.files?.[0]; if (!file) { $("#builderPostImagePreview").hidden = true; return; } if (file.size > 8*1024*1024) { toast("Project images must be 8 MB or smaller."); event.target.value = ""; return; } const url = URL.createObjectURL(file); $("#builderPostImagePreviewImg").src = url; $("#builderPostImagePreview").hidden = false; });
  $$("[data-feed-filter]").forEach(button => button.addEventListener("click", () => { builderFeedFilter = button.dataset.feedFilter; $$("[data-feed-filter]").forEach(item => item.classList.toggle("active", item === button)); renderBuilderFeed(); }));
  $("#refreshBuilderFeedBtn").onclick = () => loadBuilderFeed();
  $("#createBuilderPostSideBtn").onclick = openBuilderPostComposer;
  $("#addHackathonHistoryBtn").onclick = () => { if (requireAccount()) { $("#hackathonHistoryForm").reset(); $("#hackathonHistoryMessage").textContent = ""; showModal("hackathonHistoryModal"); } };
  $("#hackathonHistoryForm").addEventListener("submit", saveHackathonHistory);
  $("#addProjectBtn").onclick = () => requireAccount() && showModal("projectModal");
  $("#projectForm").addEventListener("submit", createProject);
  $$("[data-close]").forEach(button => button.addEventListener("click", () => { const id = button.dataset.close; if (id === "profileModal") closeProfileModal(); else hideModal(id); }));
  $$(".modal-backdrop").forEach(modal => modal.addEventListener("click", e => { if (e.target === modal) { if (modal.id === "profileModal") closeProfileModal(); else hideModal(modal.id); } }));
  document.addEventListener("keydown", e => { if (e.key === "Escape") { closeMainNav(); closeVotersModal(); } if (e.key === "Escape") ["authModal","memberModal","groupModal","projectModal","eventModal","teamBuilderModal","manageGroupModal"].forEach(hideModal); if (e.key === "Escape") { closeProfileModal(); if(currentRouteName()==="aiwish") navigateToRoute("home"); else { $("#aiPanel").hidden = true; setAiHistoryOpen(false); $("#aiLaunchBtn").setAttribute("aria-expanded", "false"); } } });
  let eventSearchTimer = null;
  ["#eventSearch","#eventSkill"].forEach(sel=>{const el=$(sel);if(el)el.addEventListener("input",()=>{clearTimeout(eventSearchTimer);eventSearchTimer=setTimeout(()=>{allEventsVisible=24;renderEvents();syncDiscoveryCardStates();},140);});});
  ["#eventCategory","#eventCountry","#eventEligibility","#eventRegion","#eventMode","#eventTrack","#eventSource","#eventLevel","#eventCost","#eventDeadline","#eventSort"].forEach(sel=>{const el=$(sel);if(el)el.addEventListener("change",()=>{allEventsVisible=24;renderEvents();syncDiscoveryCardStates();});});
  const syncDiscoveryCardStates = () => {
    const source=$("#eventSource")?.value || "all", skill=$("#eventSkill")?.value || "";
    document.querySelectorAll("[data-platform-filter]").forEach(card=>{const active=source!=="all"&&canonicalPlatform(source)===canonicalPlatform(card.dataset.platformFilter);card.classList.toggle("active",active);card.setAttribute("aria-pressed",String(active));});
    document.querySelectorAll("[data-skill-filter]").forEach(card=>{const active=Boolean(skill)&&skill.toLowerCase()===card.dataset.skillFilter.toLowerCase();card.classList.toggle("active",active);card.setAttribute("aria-pressed",String(active));});
  };
  document.querySelectorAll("[data-platform-filter]").forEach(card=>card.addEventListener("click",()=>{
    const select=$("#eventSource"), key=canonicalPlatform(card.dataset.platformFilter), current=select.value;
    if(current!=="all"&&canonicalPlatform(current)===key) select.value="all";
    else { let option=[...select.options].find(o=>o.value!=="all"&&canonicalPlatform(o.value)===key); if(!option){option=document.createElement("option");option.value=card.dataset.platformFilter;option.textContent=card.dataset.platformFilter;select.append(option);} select.value=option.value; }
    allEventsVisible=24;renderEvents();syncDiscoveryCardStates();$("#eventGridAll")?.scrollIntoView({behavior:"smooth",block:"start"});
  }));
  document.querySelectorAll("[data-skill-filter]").forEach(card=>card.addEventListener("click",()=>{
    const input=$("#eventSkill"), value=card.dataset.skillFilter;
    input.value=input.value.toLowerCase()===value.toLowerCase()?"":value;
    allEventsVisible=24;renderEvents();syncDiscoveryCardStates();$("#eventGridAll")?.scrollIntoView({behavior:"smooth",block:"start"});
  }));
  $("#clearPlatformFilter")?.addEventListener("click",()=>{if($("#eventSource"))$("#eventSource").value="all";allEventsVisible=24;renderEvents();syncDiscoveryCardStates();});

  $("#clearEventFilters").onclick=()=>{["#eventSearch","#eventSkill"].forEach(id=>$(id).value="");["#eventCategory","#eventCountry","#eventEligibility","#eventRegion","#eventMode","#eventTrack","#eventSource","#eventLevel","#eventCost","#eventDeadline","#eventSort"].forEach(id=>{const el=$(id);if(el)el.value=id==="#eventSort"?"newest":"all";});allEventsVisible=24;renderEvents();syncDiscoveryCardStates();};
  $("#loadMoreEvents").onclick=showMoreOpportunities;
  const refreshHomeEvents = $("#refreshEventsBtn");
  if (refreshHomeEvents) refreshHomeEvents.onclick = () => loadEvents({ forceRefresh: true });
  $("#retryExploreLoad")?.addEventListener("click", () => { void loadEvents({ forceRefresh: true }); });
  // Refresh cached opportunities only when the user returns to a relevant route
  // and the last successful hydration is old. No background polling or duplicate reads.
  const refreshOpportunityFeed = async () => {
    if (!db || document.hidden || !["home", "opportunities"].includes(currentRouteName())) return;
    if (Date.now() - lastOpportunityRefreshAt < 30 * 60 * 1000) return;
    await loadEvents();
  };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) void refreshOpportunityFeed(); });
  $("#discoverySourceForm").addEventListener("submit", addDiscoverySource);
  $("#runDiscoveryBtn").onclick = runDiscoveryManually;
  $("#heroSearch").addEventListener("keydown", e => { if (e.key === "Enter") runHeroSearch(); }); $("#heroSearchBtn").onclick = runHeroSearch;
  $("#aiLaunchBtn").onclick = () => { if(currentRouteName()==="aiwish") navigateToRoute("home"); const panel=$("#aiPanel"),assistant=$("#aiAssistant"); if(panel.parentElement!==assistant) assistant.append(panel); panel.classList.remove("ai-panel-page"); setAiMode("chat"); panel.hidden=!panel.hidden; $("#aiLaunchBtn").setAttribute("aria-expanded",String(!panel.hidden)); if(!panel.hidden) setAiHistoryOpen(false); };
  $("#aiHistoryToggle").onclick = () => setAiHistoryOpen($("#aiHistoryDrawer").hidden);
  $("#aiCloseBtn").onclick = () => { if(currentRouteName()==="aiwish"){navigateToRoute("home");return;} $("#aiPanel").hidden=true; setAiHistoryOpen(false); $("#aiLaunchBtn").setAttribute("aria-expanded","false"); };
  $("#aiNewChatBtn").onclick = () => currentUser ? startAiConversation(aiMode) : (openAuth(), toast("Sign in to keep a private AI history."));
  $("#aiClearHistoryBtn").onclick = clearAiHistoryForMode;
  $("#aiForm").addEventListener("submit", sendAiMessage);
  $("#aiInput").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#aiForm").requestSubmit(); } });
  $("#peopleSearch").addEventListener("input", searchPeople); $("#peopleRole").onchange = searchPeople; $("#lookingForTeamOnly").onchange = searchPeople;
  $("#backToExploreBtn").onclick = () => { navigateToRoute("opportunities"); };
  $("#themeToggle").onclick = () => { const prefs=readAppPrefs();prefs.theme=document.body.classList.contains("light")?"dark":"light";localStorage.setItem("hackverse-app-preferences",JSON.stringify(prefs));localStorage.setItem("hackverse-theme",prefs.theme);applyAppPrefs();if($("#settingTheme"))$("#settingTheme").value=prefs.theme; };
  const mainNav = document.querySelector(".desktop-nav");
  const closeMainNav = () => {
    mainNav?.classList.remove("mobile-open");
    $("#menuToggle").setAttribute("aria-expanded", "false");
    $("#menuToggle").setAttribute("aria-label", "Open navigation");
    $("#navMoreMenu").hidden = true;
    $("#navMoreBtn").setAttribute("aria-expanded", "false");
  };
  $("#menuToggle").onclick = () => {
    const open = mainNav.classList.toggle("mobile-open");
    $("#menuToggle").setAttribute("aria-expanded", String(open));
    $("#menuToggle").setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
  };
  $("#navMoreBtn").onclick = () => {
    const menu = $("#navMoreMenu");
    menu.hidden = !menu.hidden;
    $("#navMoreBtn").setAttribute("aria-expanded", String(!menu.hidden));
  };
  $$(".desktop-nav a").forEach(a => a.addEventListener("click", closeMainNav));
  document.addEventListener("click", event => {
    if (!mainNav?.classList.contains("mobile-open") && $("#navMoreMenu").hidden) return;
    if (!event.target.closest(".topbar")) closeMainNav();
  });
  handleRoute();
}
function runHeroSearch() { if (!requireAccount()) return; $("#eventSearch").value = $("#heroSearch").value; renderEvents(); navigateToRoute("opportunities"); }

window.addEventListener("popstate", () => handleRoute({ force: true }));
bindUI();
initSupabase();
