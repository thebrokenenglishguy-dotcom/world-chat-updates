import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  addDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  runTransaction,
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

import {
  bytesToBase64,
  base64ToBytes,
  generateEcKeyPair,
  hashPin,
  encryptDirect,
  decryptDirect,
  encryptRoom,
  decryptRoom,
  normalizePhone,
  normalizeEmail,
  normalizeUsername,
  directPairId,
  parseInviteCode,
  encodeImageEnvelope,
  encodeFileEnvelope,
  encodeChunkedFileEnvelope,
  decodeMediaEnvelope,
} from "./crypto.js";
import { WebCallManager } from "./webrtc.js";

// Connected to the exact same Firebase project (`world-chat-73d1f`) as World Chat Android
const firebaseConfig = {
  apiKey: "AIzaSyB7n744BOIZ-NBX_gFQ_eDsq6n_R2K7ujw",
  authDomain: "world-chat-73d1f.firebaseapp.com",
  projectId: "world-chat-73d1f",
  storageBucket: "world-chat-73d1f.firebasestorage.app",
  messagingSenderId: "946935603091",
  appId: "1:946935603091:android:e0ec2e31c27c7873971266",
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

const PREFS_KEY = "worldchat_web_profile_v1";
const SAVED_CONTACTS_KEY = "worldchat_web_saved_contacts_v1";
const DELETED_FOR_ME_KEY = "makersguild_web_deleted_for_me_v1";
const CHUNK_RAW_BYTES = 450_000;
const MAX_UPLOAD_RAW_BYTES = 120 * 1024 * 1024;
const WEB_EMOJIS = [
  "😀", "😃", "😄", "😁", "😆", "😅", "😂", "🤣", "😊", "😍", "🥰", "😘",
  "😎", "🤓", "🤩", "🥳", "😏", "😒", "😢", "😭", "😡", "🤯", "😱", "🤔",
  "🤫", "🙄", "😴", "🤢", "🤮", "😈", "👿", "💩", "👻", "💀", "👽", "🤖",
  "😺", "😻", "😹", "👋", "👌", "✌️", "🤞", "🤘", "🤙", "👍", "👎", "👏",
  "🙌", "🤝", "🙏", "💪", "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "💔",
  "🔥", "✨", "🎉", "🎊", "🏆", "📱", "💻", "📦", "🚀", "✅", "❌", "💯",
];

function loadDeletedForMeSet() {
  try {
    const arr = JSON.parse(localStorage.getItem(DELETED_FOR_ME_KEY) || "[]");
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function markDeletedForMeLocal(msgId) {
  state.deletedForMeIds.add(msgId);
  try {
    localStorage.setItem(DELETED_FOR_ME_KEY, JSON.stringify([...state.deletedForMeIds].slice(-500)));
  } catch {}
}

function fmtFileSize(bytes) {
  const n = Number(bytes || 0);
  if (!n || n <= 0) return "";
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function fmtDateDivider(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const sameDay = (a, b) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(d, now)) return "Today";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

function isSameDayTs(a, b) {
  if (!a || !b) return false;
  const da = new Date(a);
  const dbDate = new Date(b);
  return (
    da.getFullYear() === dbDate.getFullYear() &&
    da.getMonth() === dbDate.getMonth() &&
    da.getDate() === dbDate.getDate()
  );
}

function detectBrowserLabel() {
  const ua = navigator.userAgent || "";
  const browser = ua.includes("Edg")
    ? "Edge"
    : ua.includes("Chrome")
    ? "Chrome"
    : ua.includes("Firefox")
    ? "Firefox"
    : ua.includes("Safari")
    ? "Safari"
    : "Web Browser";
  const os = ua.includes("Windows")
    ? "Windows"
    : ua.includes("Mac")
    ? "macOS"
    : ua.includes("Android")
    ? "Android"
    : ua.includes("Linux")
    ? "Linux"
    : "Desktop";
  return `${browser} on ${os}`;
}

function loadProfile() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
  } catch {
    return null;
  }
}

function saveProfileLocal(profile) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(profile));
}

function loadSavedContacts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_CONTACTS_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSavedContactsLocal(list) {
  localStorage.setItem(SAVED_CONTACTS_KEY, JSON.stringify(list));
}

function phoneMatchKeys(rawPhone) {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return [];
  return digits.length > 10 ? [digits, digits.slice(-10)] : [digits];
}

function getSavedPhoneKeySet() {
  const keys = new Set();
  for (const item of state.savedContacts) {
    for (const k of phoneMatchKeys(item.phone)) keys.add(k);
  }
  return keys;
}

function resolveSavedContactName(rawPhone) {
  const targetKeys = phoneMatchKeys(rawPhone);
  for (const item of state.savedContacts) {
    const itemKeys = phoneMatchKeys(item.phone);
    if (itemKeys.some((k) => targetKeys.includes(k))) {
      return (item.name || "").trim() || rawPhone || "Saved Contact";
    }
  }
  return rawPhone || "Saved Contact";
}

function getVisibleContacts() {
  const savedKeys = getSavedPhoneKeySet();
  if (savedKeys.size === 0) return [];
  return state.directoryUsers
    .filter((u) => phoneMatchKeys(u.phone).some((k) => savedKeys.has(k)))
    .map((u) => ({
      ...u,
      displayName: resolveSavedContactName(u.phone),
      username: "",
      email: "",
    }));
}

function encodeImageFileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const side = Math.min(img.width, img.height);
        const sx = Math.floor((img.width - side) / 2);
        const sy = Math.floor((img.height - side) / 2);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        let quality = 0.72;
        let dataUrl = canvas.toDataURL("image/jpeg", quality);
        let b64 = dataUrl.split(",")[1] || "";
        while (b64.length > 64000 && quality > 0.25) {
          quality -= 0.12;
          dataUrl = canvas.toDataURL("image/jpeg", quality);
          b64 = dataUrl.split(",")[1] || "";
        }
        resolve(b64);
      };
      img.onerror = () => reject(new Error("Could not decode selected image."));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error("Could not read selected image."));
    reader.readAsDataURL(file);
  });
}

function renderAvatarHtml({ name, photoBase64 = "", bg = "#8B5CF6", sizePx = 48, online = false }) {
  const fontSize = Math.max(12, Math.round(sizePx * 0.34));
  const inner = photoBase64
    ? `<img class="avatar-img" src="data:image/jpeg;base64,${esc(photoBase64)}" alt="${esc(name)}" />`
    : `${esc(initials(name))}`;
  return `<div class="avatar" style="width:${sizePx}px;height:${sizePx}px;font-size:${fontSize}px;background:${bg}">${inner}${online ? `<span class="online-dot"></span>` : ""}</div>`;
}

const state = {
  profile: loadProfile(),
  savedContacts: loadSavedContacts(),
  deletedForMeIds: loadDeletedForMeSet(),
  dark: localStorage.getItem("worldchat_dark") === "1",
  authTab: "link",
  verifiedInvite: null,
  webLinkSession: null,
  authLoading: false,
  authError: "",
  scannerOpen: false,
  folder: "ALL",
  searchOpen: false,
  searchQuery: "",
  directoryUsers: [],
  directChats: [],
  rooms: [],
  savedRoomSummary: null,
  activeChat: null, // { id, title, subtitle, folder, peerUserId, peerPhone, peerEmail, peerPublicKey }
  messages: [],
  replyTo: null,
  reactionTarget: null,
  draftText: "",
  emojiPickerOpen: false,
  uploadProgress: "",
  downloadingMsgIds: new Set(),
  viewingPhotoSrc: null,
  contactsOpen: false,
  inviteModalOpen: false,
  profileModalOpen: false,
  newGroupModalOpen: false,
  myInvites: [],
  activeInvite: null,
  recording: false,
  recordingSec: 0,
  call: { phase: "IDLE" },
  callMinimized: false,
  bubblePos: null,
  ownPhotoFullOpen: false,
  freelancePublicPage: new URLSearchParams(window.location.search).get("page") === "freelance",
  freelanceJobs: [],
  freelanceApps: [],
  freelanceTeam: { teamPhones: [], teamCode: "" },
  unlockedTeamCode: "",
  submitJobOpen: false,
  applyJob: null,
  teamPortalOpen: false,
  teamPortalTab: "JOBS",
  editJob: null,
};

let unsubUsers = null;
let unsubDirectChats = null;
let unsubRooms = null;
let unsubLinkedSession = null;
let unsubWebLinkPending = null;
let unsubCalls = null;
let unsubInvites = null;
let unsubMessages = null;
let unsubFreelanceTeam = null;
let unsubFreelanceJobs = null;
let unsubFreelanceApps = null;
let heartbeatTimer = null;
let scannerStream = null;
let scannerRaf = null;
let mediaRecorder = null;
let recordedChunks = [];
let recordTimer = null;
let recordStart = 0;

const callManager = new WebCallManager(
  {
    createCallOffer: (c) =>
      setDoc(doc(db, "calls", c.callId), {
        callId: c.callId,
        fromUserId: c.fromUserId,
        fromName: c.fromName,
        toUserId: c.toUserId,
        callType: c.callType,
        offerSdp: c.offerSdp,
        answerSdp: "",
        status: "RINGING",
        createdAt: Date.now(),
      }),
    answerCall: (callId, answerSdp) =>
      updateDoc(doc(db, "calls", callId), { answerSdp, status: "ACCEPTED" }),
    updateCallStatus: (callId, status) =>
      updateDoc(doc(db, "calls", callId), { status }),
    sendIceCandidate: (callId, fromCaller, cand) =>
      addDoc(
        collection(db, "calls", callId, fromCaller ? "callerCandidates" : "calleeCandidates"),
        cand
      ),
    observeCallSession: (callId, cb) =>
      onSnapshot(doc(db, "calls", callId), (snap) => {
        if (snap.exists()) cb(snap.data());
      }),
    observeIceCandidates: (callId, fromCaller, cb) =>
      onSnapshot(
        collection(db, "calls", callId, fromCaller ? "callerCandidates" : "calleeCandidates"),
        (snap) => {
          snap.docChanges().forEach((ch) => cb({ id: ch.doc.id, ...ch.doc.data() }));
        }
      ),
  },
  (callState) => {
    state.call = callState;
    if (callState.phase === "IDLE") {
      state.callMinimized = false;
    }
    render();
    attachCallVideoElements();
  }
);

function attachCallVideoElements() {
  const remoteEl = document.getElementById("remoteVideo");
  const localEl = document.getElementById("localVideo");
  if (remoteEl && callManager.remoteStream && remoteEl.srcObject !== callManager.remoteStream) {
    remoteEl.srcObject = callManager.remoteStream;
  }
  if (localEl && callManager.localStream && localEl.srcObject !== callManager.localStream) {
    localEl.srcObject = callManager.localStream;
  }
}

function applyTheme() {
  document.body.classList.toggle("dark", state.dark);
}

function stopCloudListeners() {
  unsubUsers?.();
  unsubDirectChats?.();
  unsubRooms?.();
  unsubLinkedSession?.();
  unsubCalls?.();
  unsubInvites?.();
  unsubMessages?.();
  unsubFreelanceTeam?.();
  unsubFreelanceJobs?.();
  unsubFreelanceApps?.();
  unsubUsers = unsubDirectChats = unsubRooms = unsubLinkedSession = unsubCalls = unsubInvites = unsubMessages = null;
  unsubFreelanceTeam = unsubFreelanceJobs = unsubFreelanceApps = null;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

function stopPendingWebLink() {
  unsubWebLinkPending?.();
  unsubWebLinkPending = null;
  state.webLinkSession = null;
}

async function startWebLinkSession() {
  stopPendingWebLink();
  const sessionId = `lnk_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const ephemKp = await generateEcKeyPair();
  const now = Date.now();
  const expiresAt = now + 600_000;
  const qrPayload = `makersguild://link/${sessionId}?k=${encodeURIComponent(ephemKp.publicKeyBase64)}`;
  state.webLinkSession = {
    sessionId,
    qrPayload,
    ephemeralPriv: ephemKp.privateKeyBase64,
    status: "CREATING",
    expiresAt,
  };
  render();
  try {
    await setDoc(doc(db, "web_link_sessions", sessionId), {
      sessionId,
      ephemeralPublicKey: ephemKp.publicKeyBase64,
      deviceLabel: detectBrowserLabel(),
      status: "PENDING",
      approvedUserId: "",
      approverPublicKey: "",
      wrappedPayload: "",
      wrappedIv: "",
      createdAt: now,
      expiresAt,
    });
    if (!state.webLinkSession || state.webLinkSession.sessionId !== sessionId) return;
    state.webLinkSession.status = "PENDING";
    render();

    unsubWebLinkPending = onSnapshot(doc(db, "web_link_sessions", sessionId), async (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (d.status === "APPROVED" && d.wrappedPayload && d.wrappedIv && d.approverPublicKey) {
        try {
          const jsonStr = await decryptDirect(
            d.wrappedPayload,
            d.wrappedIv,
            ephemKp.privateKeyBase64,
            d.approverPublicKey
          );
          const payload = JSON.parse(jsonStr);
          if (!payload.userId || !payload.privateKey || !payload.publicKey) {
            throw new Error("Incomplete link payload");
          }
          if (Array.isArray(payload.savedContacts) && payload.savedContacts.length > 0) {
            const merged = [...state.savedContacts];
            for (const c of payload.savedContacts) {
              if (!c?.phone) continue;
              const keys = phoneMatchKeys(c.phone);
              const exists = merged.some((m) => phoneMatchKeys(m.phone).some((k) => keys.includes(k)));
              if (!exists) merged.push({ name: c.name || "", phone: c.phone });
            }
            state.savedContacts = merged;
            saveSavedContactsLocal(merged);
          }
          state.profile = {
            userId: payload.userId,
            phone: payload.phone || "",
            email: payload.email || "",
            displayName: payload.displayName || "User",
            username: payload.username || "@user",
            bio: payload.bio || "",
            photoBase64: payload.photoBase64 || "",
            publicKey: payload.publicKey,
            privateKey: payload.privateKey,
            linkedSessionId: sessionId,
          };
          saveProfileLocal(state.profile);
          await updateDoc(doc(db, "web_link_sessions", sessionId), {
            status: "ACTIVE",
            wrappedPayload: "",
            wrappedIv: "",
            lastActiveAt: Date.now(),
          }).catch(() => {});
          stopPendingWebLink();
          await startCloudSync();
        } catch (err) {
          state.authError = err.message || "Could not decrypt linked session. Click Refresh QR.";
          stopPendingWebLink();
          render();
        }
      }
    });
  } catch (err) {
    state.authError = err.message || "Could not start QR link session.";
    state.webLinkSession = null;
    render();
  }
}

function startFreelanceListeners() {
  if (!unsubFreelanceTeam) {
    unsubFreelanceTeam = onSnapshot(doc(db, "app_config", "freelance_team"), (snap) => {
      if (!snap.exists()) {
        state.freelanceTeam = { teamPhones: [], teamCode: "" };
      } else {
        const d = snap.data();
        const list = Array.isArray(d.teamPhones) ? d.teamPhones.map((x) => String(x || "").trim()).filter(Boolean) : [];
        if (d.teamPhone && String(d.teamPhone).trim()) list.push(String(d.teamPhone).trim());
        state.freelanceTeam = { teamPhones: [...new Set(list)], teamCode: String(d.teamCode || "").trim() };
      }
      render();
    });
  }
  if (!unsubFreelanceJobs) {
    unsubFreelanceJobs = onSnapshot(collection(db, "freelance_jobs"), (snap) => {
      state.freelanceJobs = snap.docs
        .map((d) => ({ jobId: d.id, ...d.data() }))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      render();
    });
  }
  if (!unsubFreelanceApps) {
    unsubFreelanceApps = onSnapshot(collection(db, "freelance_applications"), (snap) => {
      state.freelanceApps = snap.docs
        .map((d) => ({ appId: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      render();
    });
  }
}

function isTeamMember() {
  const cfg = state.freelanceTeam || { teamPhones: [], teamCode: "" };
  const myKeys = phoneMatchKeys(state.profile?.phone || "");
  const teamKeySet = new Set(cfg.teamPhones.flatMap((p) => phoneMatchKeys(p)));
  return (
    myKeys.some((k) => teamKeySet.has(k)) ||
    (cfg.teamCode && state.unlockedTeamCode === cfg.teamCode)
  );
}

async function ensureLocalKeyPairForUser(userId) {
  if (state.profile?.publicKey && state.profile?.privateKey) {
    return { publicKeyBase64: state.profile.publicKey, privateKeyBase64: state.profile.privateKey };
  }
  const kp = await generateEcKeyPair();
  state.profile.publicKey = kp.publicKeyBase64;
  state.profile.privateKey = kp.privateKeyBase64;
  saveProfileLocal(state.profile);
  await setDoc(doc(db, "users", userId), { publicKey: kp.publicKeyBase64, lastSeen: Date.now() }, { merge: true });
  return kp;
}

async function startCloudSync() {
  stopCloudListeners();
  const me = state.profile;
  if (!me || !me.userId) return;

  await ensureLocalKeyPairForUser(me.userId).catch(() => {});
  startFreelanceListeners();

  unsubUsers = onSnapshot(collection(db, "users"), (snap) => {
    const now = Date.now();
    state.directoryUsers = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((u) => (u.userId || u.id) !== me.userId)
      .map((u) => ({
        userId: u.userId || u.id,
        displayName: u.displayName || "User",
        username: u.username || "@user",
        phone: u.phone || "",
        email: u.email || "",
        publicKey: u.publicKey || "",
        photoBase64: u.photoBase64 || "",
        online: now - (u.lastSeen || 0) < 120_000,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
    render();
  });

  unsubDirectChats = onSnapshot(
    query(collection(db, "direct_chats"), where("participants", "array-contains", me.userId)),
    (snap) => {
      state.directChats = snap.docs
        .map((d) => {
          const data = d.data();
          const peerId = (data.participants || []).find((p) => p !== me.userId);
          if (!peerId) return null;
          const peerPhone = data.participantPhones?.[peerId] || "";
          return {
            id: `dm_${peerId}`,
            pairId: d.id,
            peerUserId: peerId,
            title: resolveSavedContactName(peerPhone),
            peerPhone,
            peerEmail: "",
            folder: "PERSONAL",
            lastMessagePreview: data.lastMessagePreview || "",
            lastMessageTime: data.lastMessageTime || 0,
            lastSenderId: data.lastSenderId || "",
            lastMessageStatus: data.lastMessageStatus || "SENT",
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.lastMessageTime - a.lastMessageTime);
      render();
    }
  );

  unsubCalls = onSnapshot(
    query(collection(db, "calls"), where("toUserId", "==", me.userId)),
    (snap) => {
      const cutoff = Date.now() - 60_000;
      snap.docs.forEach((d) => {
        const data = d.data();
        if (data.status === "RINGING" && (data.createdAt || 0) >= cutoff) {
          callManager.onIncomingCall(data);
        }
      });
    }
  );

  unsubInvites = onSnapshot(
    query(collection(db, "invites"), where("createdByUserId", "==", me.userId)),
    (snap) => {
      state.myInvites = snap.docs
        .map((d) => d.data())
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (state.activeInvite) {
        const updated = state.myInvites.find((i) => i.code === state.activeInvite.code);
        if (updated) state.activeInvite = updated;
      }
      render();
    }
  );

  if (me.linkedSessionId) {
    unsubLinkedSession = onSnapshot(doc(db, "web_link_sessions", me.linkedSessionId), (snap) => {
      if (!snap.exists() || snap.data()?.status === "REVOKED") {
        stopCloudListeners();
        localStorage.removeItem(PREFS_KEY);
        state.profile = null;
        state.activeChat = null;
        state.authError = "This browser session was logged out from your phone.";
        render();
        startWebLinkSession();
      }
    });
  }

  unsubRooms = onSnapshot(collection(db, "rooms"), (snap) => {
    const savedId = `saved_${me.userId}`;
    let savedDoc = null;
    const rooms = [];
    for (const d of snap.docs) {
      const data = d.data();
      const rid = data.roomId || d.id;
      if (rid === savedId) {
        savedDoc = data;
        continue;
      }
      if (rid.startsWith("saved_")) continue;
      const members = Array.isArray(data.memberIds) ? data.memberIds : [];
      if (rid === "room_lobby" || members.includes(me.userId)) {
        rooms.push({
          id: rid,
          title: data.title || rid,
          subtitle: `${data.folder === "CHANNELS" ? "Channel" : "Group"} • ${members.length || 1} members`,
          folder: data.folder || "GROUPS",
          photoBase64: data.photoBase64 || "",
          lastMessagePreview: data.lastMessagePreview || "",
          lastMessageTime: data.lastMessageTime || data.createdAt || 0,
          lastSenderId: data.lastSenderId || "",
        });
      }
    }
    state.savedRoomSummary = savedDoc;
    state.rooms = rooms.sort((a, b) => (b.lastMessageTime || 0) - (a.lastMessageTime || 0));
    render();
  });

  heartbeatTimer = setInterval(() => {
    setDoc(doc(db, "users", me.userId), { lastSeen: Date.now() }, { merge: true }).catch(() => {});
    if (me.linkedSessionId) {
      updateDoc(doc(db, "web_link_sessions", me.linkedSessionId), { lastActiveAt: Date.now() }).catch(() => {});
    }
  }, 45_000);
}

async function verifyInviteCode(rawText) {
  state.authError = "";
  const code = parseInviteCode(rawText);
  if (!code) {
    state.authError = "Not a valid World Chat Invite QR code.";
    render();
    return;
  }
  state.authLoading = true;
  render();
  try {
    const snap = await getDoc(doc(db, "invites", code));
    if (!snap.exists()) throw new Error("Invalid QR invite code.");
    const data = snap.data();
    if (data.used === true) throw new Error("This QR invite has already been used.");
    state.verifiedInvite = data;
  } catch (err) {
    state.verifiedInvite = null;
    state.authError = err.message || "Could not verify QR invite.";
  } finally {
    state.authLoading = false;
    render();
  }
}

async function registerWithInvite({ name, username, phone, email, pin }) {
  state.authError = "";
  const invite = state.verifiedInvite;
  if (!invite) {
    state.authError = "Please scan an existing customer's Invite QR first.";
    render();
    return;
  }
  const normPhone = normalizePhone(phone);
  const normEmail = normalizeEmail(email);
  const cleanName = name.trim();
  const normUser = normalizeUsername(username, cleanName);
  const cleanPin = pin.trim();
  if (!cleanName || !normPhone || !normEmail.includes("@") || cleanPin.length < 4) {
    state.authError = "Enter Name, Mobile Number, valid Email ID, and a 4+ character PIN.";
    render();
    return;
  }

  state.authLoading = true;
  render();
  try {
    const phoneMatch = await getDocs(query(collection(db, "users"), where("phone", "==", normPhone)));
    if (!phoneMatch.empty) throw new Error("Mobile number already registered. Use Permanent Sign In.");
    const emailMatch = await getDocs(query(collection(db, "users"), where("email", "==", normEmail)));
    if (!emailMatch.empty) throw new Error("Email ID already registered. Use Permanent Sign In.");

    const userId = "usr_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    const kp = await generateEcKeyPair();
    const pHash = await hashPin(cleanPin, userId);
    const now = Date.now();
    const inviteRef = doc(db, "invites", invite.code);
    const userRef = doc(db, "users", userId);

    await runTransaction(db, async (tx) => {
      const invSnap = await tx.get(inviteRef);
      if (!invSnap.exists() || invSnap.data().used === true) {
        throw new Error("This Invite QR was already redeemed.");
      }
      const invData = invSnap.data();
      tx.update(inviteRef, {
        used: true,
        usedByUserId: userId,
        usedByName: cleanName,
        usedAt: now,
      });
      tx.set(userRef, {
        userId,
        phone: normPhone,
        email: normEmail,
        displayName: cleanName,
        username: normUser,
        bio: "Using World Chat on iPhone",
        publicKey: kp.publicKeyBase64,
        pinHash: pHash,
        invitedBy: invData.createdByUserId || "",
        invitedByName: invData.createdByName || "",
        inviteCode: invite.code,
        permanentCustomer: true,
        lastSeen: now,
      });
    });

    state.profile = {
      userId,
      phone: normPhone,
      email: normEmail,
      displayName: cleanName,
      username: normUser,
      bio: "Using World Chat on iPhone",
      publicKey: kp.publicKeyBase64,
      privateKey: kp.privateKeyBase64,
    };
    state.verifiedInvite = null;
    saveProfileLocal(state.profile);
    await startCloudSync();
  } catch (err) {
    state.authError = err.message || "Registration failed.";
  } finally {
    state.authLoading = false;
    render();
  }
}

async function signInExisting({ identifier, pin }) {
  state.authError = "";
  const idTrim = identifier.trim();
  const cleanPin = pin.trim();
  if (!idTrim || cleanPin.length < 4) {
    state.authError = "Enter your mobile number/email and Password/PIN.";
    render();
    return;
  }
  state.authLoading = true;
  render();
  try {
    const q = idTrim.includes("@")
      ? query(collection(db, "users"), where("email", "==", normalizeEmail(idTrim)))
      : query(collection(db, "users"), where("phone", "==", normalizePhone(idTrim)));
    const snap = await getDocs(q);
    if (snap.empty) throw new Error("No permanent account found. Scan an Invite QR to create one.");
    const u = snap.docs[0].data();
    const userId = u.userId || snap.docs[0].id;
    const enteredHash = await hashPin(cleanPin, userId);

    const kp = await generateEcKeyPair();
    if (!u.pinHash) {
      await setDoc(doc(db, "users", userId), { pinHash: enteredHash, publicKey: kp.publicKeyBase64, lastSeen: Date.now() }, { merge: true });
    } else if (u.pinHash !== enteredHash) {
      throw new Error("Incorrect Password / PIN.");
    } else {
      await setDoc(doc(db, "users", userId), { publicKey: kp.publicKeyBase64, lastSeen: Date.now() }, { merge: true });
    }

    state.profile = {
      userId,
      phone: u.phone || "",
      email: u.email || "",
      displayName: u.displayName || "User",
      username: u.username || "@user",
      bio: u.bio || "",
      photoBase64: u.photoBase64 || "",
      publicKey: kp.publicKeyBase64,
      privateKey: kp.privateKeyBase64,
    };
    saveProfileLocal(state.profile);
    await startCloudSync();
  } catch (err) {
    state.authError = err.message || "Sign in failed.";
  } finally {
    state.authLoading = false;
    render();
  }
}

async function decodeIncomingDoc(m, docId, { me, isDirect, peerPub, roomId, isSaved }) {
  const isDeleted = m.deleted === true;
  if (isDeleted) {
    return {
      ...m,
      id: m.id || docId,
      isFromMe: m.senderId === me.userId,
      messageType: "DELETED",
      text: "Deleted message",
      audioUrl: null,
      imageDataUrl: null,
      fileAttachment: null,
      chunkFile: null,
    };
  }
  let plain = m.text || "";
  if (m.encrypted && m.ciphertext && m.iv) {
    try {
      if (isSaved && me.privateKey && me.publicKey) {
        plain = await decryptDirect(m.ciphertext, m.iv, me.privateKey, me.publicKey);
      } else if (isDirect && me.privateKey && peerPub) {
        plain = await decryptDirect(m.ciphertext, m.iv, me.privateKey, peerPub);
      } else if (!isDirect) {
        plain = await decryptRoom(m.ciphertext, m.iv, roomId);
      } else {
        plain = "🔒 Encrypted message";
      }
    } catch {
      plain = "🔒 Encrypted message";
    }
  }
  let audioUrl = null;
  let imageDataUrl = null;
  let fileAttachment = null;
  let chunkFile = null;
  let text = plain;
  if (m.messageType === "AUDIO") {
    try {
      const bytes = base64ToBytes(plain);
      audioUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mp4" }));
      text = "Voice message";
    } catch {
      text = "🔒 Encrypted voice message";
    }
  } else {
    const media = decodeMediaEnvelope(plain);
    if (media?.kind === "IMAGE") {
      imageDataUrl = `data:image/jpeg;base64,${media.base64Jpeg}`;
      text = media.caption || "";
    } else if (media?.kind === "FILE") {
      const bytes = base64ToBytes(media.base64Bytes);
      const blob = new Blob([bytes], { type: media.mimeType || "application/octet-stream" });
      fileAttachment = { name: media.name, mimeType: media.mimeType, size: bytes.length, url: URL.createObjectURL(blob) };
      text = "";
    } else if (media?.kind === "CHUNK_FILE") {
      chunkFile = { name: media.name, mimeType: media.mimeType, chunkCount: media.chunkCount, totalBytes: media.totalBytes };
      text = "";
    }
  }
  return {
    ...m,
    id: m.id || docId,
    isFromMe: m.senderId === me.userId,
    text,
    audioUrl,
    imageDataUrl,
    fileAttachment,
    chunkFile,
  };
}

function openChat(chat) {
  state.activeChat = chat;
  state.messages = [];
  state.replyTo = null;
  state.emojiPickerOpen = false;
  unsubMessages?.();
  const me = state.profile;
  if (chat.peerUserId) {
    const pId = directPairId(me.userId, chat.peerUserId);
    unsubMessages = onSnapshot(
      query(collection(db, "direct_chats", pId, "messages"), orderBy("timestamp")),
      async (snap) => {
        const peerPub =
          state.directoryUsers.find((u) => u.userId === chat.peerUserId)?.publicKey ||
          chat.peerPublicKey ||
          "";
        const resolved = (
          await Promise.all(
            snap.docs.map((d) =>
              decodeIncomingDoc(d.data(), d.id, { me, isDirect: true, peerPub, roomId: pId, isSaved: false })
            )
          )
        ).filter((m) => !state.deletedForMeIds.has(m.id));
        state.messages = resolved;
        if (chat.lastSenderId && chat.lastSenderId !== me.userId && chat.lastMessageStatus !== "READ") {
          updateDoc(doc(db, "direct_chats", pId), { lastMessageStatus: "READ" }).catch(() => {});
        }
        render();
        const box = document.getElementById("messagesList");
        if (box) box.scrollTop = box.scrollHeight;
      }
    );
  } else {
    const isSaved = chat.id === "saved_messages";
    const remoteRoomId = isSaved ? `saved_${me.userId}` : chat.id;
    unsubMessages = onSnapshot(
      query(collection(db, "rooms", remoteRoomId, "messages"), orderBy("timestamp")),
      async (snap) => {
        const resolved = (
          await Promise.all(
            snap.docs.map((d) =>
              decodeIncomingDoc(d.data(), d.id, { me, isDirect: false, peerPub: "", roomId: remoteRoomId, isSaved })
            )
          )
        ).filter((m) => !state.deletedForMeIds.has(m.id));
        state.messages = resolved;
        render();
        const box = document.getElementById("messagesList");
        if (box) box.scrollTop = box.scrollHeight;
      }
    );
  }
  render();
}

async function ensureSavedRoomOnWeb(me) {
  const roomId = `saved_${me.userId}`;
  const ref = doc(db, "rooms", roomId);
  const snap = await getDoc(ref).catch(() => null);
  if (snap?.exists()) return roomId;
  const now = Date.now();
  await setDoc(ref, {
    roomId,
    title: "Saved Messages",
    folder: "PERSONAL",
    createdByUserId: me.userId,
    createdByName: me.displayName || "User",
    memberIds: [me.userId],
    pendingMemberIds: [],
    avatarColorHex: 0x2aabee,
    photoBase64: "",
    inviteToken: "",
    requireApproval: true,
    linkRequiresApproval: false,
    lastMessagePreview: "Personal notes & files",
    lastMessageTime: now,
    lastSenderId: me.userId,
    createdAt: now,
    updatedAt: now,
  }).catch(() => {});
  return roomId;
}

async function encodeWebImageAttachment(file, caption = "") {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1600;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        let q = 0.88;
        let b64 = (canvas.toDataURL("image/jpeg", q).split(",")[1] || "");
        while (b64.length > 350_000 && q > 0.4) {
          q -= 0.12;
          b64 = (canvas.toDataURL("image/jpeg", q).split(",")[1] || "");
        }
        resolve(encodeImageEnvelope(file.name, caption, b64, true));
      };
      img.onerror = () => reject(new Error("Could not decode image"));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.readAsDataURL(file);
  });
}

function setUploadBannerText(txt) {
  state.uploadProgress = txt;
  const el = document.getElementById("uploadBanner");
  if (el) {
    el.textContent = txt;
    el.style.display = txt ? "block" : "none";
  } else {
    render();
  }
}

async function sendTextOrAudio({ text, messageType = "TEXT", audioBase64 = "", audioDurationSec = 0, file = null }) {
  const chat = state.activeChat;
  const me = state.profile;
  if (!chat || !me) return;
  const msgId = crypto.randomUUID();
  const now = Date.now();
  const reply = state.replyTo;
  state.replyTo = null;

  const isSaved = chat.id === "saved_messages";
  const peerPub = chat.peerUserId
    ? state.directoryUsers.find((u) => u.userId === chat.peerUserId)?.publicKey || chat.peerPublicKey || ""
    : "";
  const isDirect = Boolean(chat.peerUserId);
  const targetCollection = isDirect ? "direct_chats" : "rooms";
  const targetDocId = isDirect
    ? directPairId(me.userId, chat.peerUserId)
    : isSaved
    ? await ensureSavedRoomOnWeb(me)
    : chat.id;

  const encryptString = async (plain) => {
    if (isSaved && me.privateKey && me.publicKey) {
      return encryptDirect(plain, me.privateKey, me.publicKey);
    }
    if (isDirect) {
      return peerPub ? encryptDirect(plain, me.privateKey, peerPub) : null;
    }
    return encryptRoom(plain, targetDocId);
  };

  let payload = messageType === "AUDIO" ? audioBase64 : text;
  let preview = messageType === "AUDIO" ? `🔒 Voice message (${audioDurationSec}s)` : "🔒 Encrypted message";
  const msgRef = doc(db, targetCollection, targetDocId, "messages", msgId);

  if (file) {
    if (file.size > MAX_UPLOAD_RAW_BYTES) {
      alert("File is too large (maximum 120 MB).");
      return;
    }
    const mime = file.type || (file.name.toLowerCase().endsWith(".apk") ? "application/vnd.android.package-archive" : "application/octet-stream");
    if (mime.startsWith("image/")) {
      setUploadBannerText(`Compressing & encrypting ${file.name}...`);
      payload = await encodeWebImageAttachment(file, text || "");
      preview = text ? `📷 HD: ${text}` : "📷 HD Photo";
    } else if (file.size <= 240_000) {
      setUploadBannerText(`Encrypting ${file.name}...`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      payload = encodeFileEnvelope(file.name, mime, bytesToBase64(bytes));
      preview = mime.startsWith("video/") ? `🎬 ${file.name}` : `📎 ${file.name}`;
    } else {
      const totalChunks = Math.ceil(file.size / CHUNK_RAW_BYTES);
      payload = encodeChunkedFileEnvelope(file.name, mime, totalChunks, file.size);
      preview = mime.startsWith("video/") ? `🎬 ${file.name}` : `📎 ${file.name}`;
      try {
        for (let idx = 0; idx < totalChunks; idx += 4) {
          const batchIndices = [];
          for (let j = idx; j < Math.min(totalChunks, idx + 4); j++) batchIndices.push(j);
          const pct = Math.min(99, Math.round((idx / totalChunks) * 100));
          setUploadBannerText(`Encrypting & uploading ${file.name}: ${pct}% (${idx}/${totalChunks} chunks)...`);
          await Promise.all(
            batchIndices.map(async (chunkIdx) => {
              const start = chunkIdx * CHUNK_RAW_BYTES;
              const end = Math.min(file.size, start + CHUNK_RAW_BYTES);
              const sliceBytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
              const sliceB64 = bytesToBase64(sliceBytes);
              const encSlice = await encryptString(sliceB64);
              await setDoc(doc(msgRef, "chunks", String(chunkIdx)), {
                index: chunkIdx,
                ciphertext: encSlice ? encSlice.ciphertextBase64 : sliceB64,
                iv: encSlice ? encSlice.ivBase64 : "",
              });
            })
          );
        }
      } catch (err) {
        setUploadBannerText("");
        alert(err.message || "Chunk upload failed.");
        return;
      }
    }
    setUploadBannerText("");
  }

  const encrypted = await encryptString(payload);
  if (!isDirect && !encrypted) return;
  if (isDirect && !encrypted) preview = text;

  if (isDirect) {
    await setDoc(
      doc(db, "direct_chats", targetDocId),
      {
        participants: [me.userId, chat.peerUserId],
        participantNames: { [me.userId]: me.displayName, [chat.peerUserId]: chat.title },
        participantPhones: { [me.userId]: me.phone, [chat.peerUserId]: chat.peerPhone || "" },
        participantEmails: { [me.userId]: me.email, [chat.peerUserId]: chat.peerEmail || "" },
        lastMessagePreview: preview.slice(0, 8000),
        lastMessageTime: now,
        lastSenderId: me.userId,
        lastMessageStatus: "DELIVERED",
      },
      { merge: true }
    );
  }

  await setDoc(msgRef, {
    id: msgId,
    senderId: me.userId,
    senderName: me.displayName,
    messageType,
    audioDurationSec,
    encrypted: !!encrypted,
    ciphertext: encrypted?.ciphertextBase64 || "",
    iv: encrypted?.ivBase64 || "",
    text: preview.slice(0, 8000),
    replyToMessageId: reply?.id || null,
    replyToPreview: encrypted ? null : reply?.text?.slice(0, 60) || null,
    replyToSender: reply?.senderName || null,
    reactionEmoji: null,
    ...(isDirect ? { status: "DELIVERED" } : {}),
    timestamp: now,
  });

  if (!isDirect) {
    updateDoc(doc(db, "rooms", targetDocId), {
      lastMessagePreview: preview.slice(0, 8000),
      lastMessageTime: now,
      lastSenderId: me.userId,
      updatedAt: now,
    }).catch(() => {});
  }
}

async function downloadChunkedAttachment(m) {
  const chat = state.activeChat;
  const me = state.profile;
  if (!chat || !me || !m.chunkFile) return;
  if (state.downloadingMsgIds.has(m.id)) return;
  state.downloadingMsgIds.add(m.id);
  render();
  try {
    const isDirect = Boolean(chat.peerUserId);
    const isSaved = chat.id === "saved_messages";
    const col = isDirect ? "direct_chats" : "rooms";
    const docId = isDirect
      ? directPairId(me.userId, chat.peerUserId)
      : isSaved
      ? `saved_${me.userId}`
      : chat.id;
    const peerPub = isDirect
      ? state.directoryUsers.find((u) => u.userId === chat.peerUserId)?.publicKey || chat.peerPublicKey || ""
      : "";
    const msgDocRef = doc(db, col, docId, "messages", m.id);
    const parts = [];
    for (let i = 0; i < m.chunkFile.chunkCount; i += 6) {
      const batch = [];
      for (let j = i; j < Math.min(m.chunkFile.chunkCount, i + 6); j++) batch.push(j);
      const docs = await Promise.all(batch.map((idx) => getDoc(doc(msgDocRef, "chunks", String(idx)))));
      for (const d of docs) {
        if (!d.exists()) throw new Error(`Missing chunk ${d.id} on server`);
        const cd = d.data();
        let sliceB64 = cd.ciphertext;
        if (cd.iv) {
          if (isSaved) sliceB64 = await decryptDirect(cd.ciphertext, cd.iv, me.privateKey, me.publicKey);
          else if (isDirect) sliceB64 = await decryptDirect(cd.ciphertext, cd.iv, me.privateKey, peerPub);
          else sliceB64 = await decryptRoom(cd.ciphertext, cd.iv, docId);
        }
        parts.push(base64ToBytes(sliceB64));
      }
    }
    const blob = new Blob(parts, { type: m.chunkFile.mimeType || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = m.chunkFile.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) {
    alert(err.message || "Could not download attachment.");
  } finally {
    state.downloadingMsgIds.delete(m.id);
    render();
  }
}

async function deleteWebMessageForEveryone(msg) {
  const chat = state.activeChat;
  const me = state.profile;
  if (!chat || !me || !msg) return;
  const isDirect = Boolean(chat.peerUserId);
  const isSaved = chat.id === "saved_messages";
  const col = isDirect ? "direct_chats" : "rooms";
  const docId = isDirect
    ? directPairId(me.userId, chat.peerUserId)
    : isSaved
    ? `saved_${me.userId}`
    : chat.id;
  const now = Math.max(Date.now(), msg.timestamp || 0);
  await updateDoc(doc(db, col, docId, "messages", msg.id), {
    encrypted: false,
    ciphertext: "",
    iv: "",
    text: "Deleted message",
    messageType: "TEXT",
    audioDurationSec: 0,
    replyToMessageId: null,
    replyToPreview: null,
    replyToSender: null,
    reactionEmoji: null,
    deleted: true,
    deletedAt: now,
  });
}

async function generateInviteCode() {
  const me = state.profile;
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (let i = 0; i < 8; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  const code = `WC-${suffix}`;
  const item = {
    code,
    createdByUserId: me.userId,
    createdByName: me.displayName,
    used: false,
    usedByUserId: "",
    usedByName: "",
    createdAt: Date.now(),
  };
  await setDoc(doc(db, "invites", code), item);
  state.activeInvite = item;
  render();
}

function stopCameraScanner() {
  if (scannerRaf) cancelAnimationFrame(scannerRaf);
  scannerRaf = null;
  scannerStream?.getTracks().forEach((t) => t.stop());
  scannerStream = null;
  state.scannerOpen = false;
  render();
}

async function startCameraScanner() {
  state.scannerOpen = true;
  render();
  try {
    scannerStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
    });
    const video = document.getElementById("qrVideo");
    if (!video) return;
    video.srcObject = scannerStream;
    await video.play();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");

    const tick = () => {
      if (!state.scannerOpen) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA && window.jsQR) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = window.jsQR(imgData.data, imgData.width, imgData.height);
        if (code?.data) {
          stopCameraScanner();
          verifyInviteCode(code.data);
          return;
        }
      }
      scannerRaf = requestAnimationFrame(tick);
    };
    scannerRaf = requestAnimationFrame(tick);
  } catch (err) {
    state.authError = "Camera unavailable—use 'Upload QR Photo' below instead.";
    stopCameraScanner();
  }
}

function initials(name) {
  const parts = (name || "?").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function minimizeCallToChat() {
  if (state.call.phase === "IDLE") return;
  state.callMinimized = true;
  const peerId = state.call.peerUserId;
  if (peerId && state.activeChat?.peerUserId !== peerId) {
    const existing = state.directChats.find((c) => c.peerUserId === peerId);
    if (existing) {
      openChat(existing);
      return;
    }
    const peerUser = state.directoryUsers.find((u) => u.userId === peerId);
    if (peerUser) {
      openChat({
        id: `dm_${peerUser.userId}`,
        peerUserId: peerUser.userId,
        title: resolveSavedContactName(peerUser.phone),
        subtitle: peerUser.phone,
        peerPhone: peerUser.phone,
        peerEmail: "",
        peerPublicKey: peerUser.publicKey,
      });
      return;
    }
  }
  render();
  attachCallVideoElements();
}

function drawQrToCanvas(canvas, text, size = 220) {
  if (!canvas || !text) return;
  if (typeof window.qrcode === "function") {
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const quietModules = 2;
    const totalModules = count + quietModules * 2;
    const cell = Math.max(2, Math.floor(size / totalModules));
    const pxSize = totalModules * cell;
    canvas.width = pxSize;
    canvas.height = pxSize;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, pxSize, pxSize);
    ctx.fillStyle = "#111827";
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + quietModules) * cell, (r + quietModules) * cell, cell, cell);
        }
      }
    }
    return;
  }
  if (window.QRCode?.toCanvas) {
    window.QRCode.toCanvas(canvas, text, { width: size, margin: 1 });
    return;
  }
  if (!document.getElementById("qrFallbackScript")) {
    const s = document.createElement("script");
    s.id = "qrFallbackScript";
    s.src = "https://unpkg.com/qrcode-generator@1.4.4/qrcode.js";
    s.onload = () => drawQrToCanvas(canvas, text, size);
    document.head.appendChild(s);
  }
}

function render() {
  applyTheme();
  const prevFocusId = document.activeElement?.id || "";
  const root = document.getElementById("app");

  if (state.call.phase !== "IDLE" && !state.callMinimized) {
    root.innerHTML = renderCallScreen();
    wireCallHandlers();
    return;
  }

  const bubbleHtml =
    state.call.phase !== "IDLE" && state.callMinimized ? renderFloatingCallBubble() : "";

  if (!state.profile) {
    if (state.freelancePublicPage) {
      root.innerHTML = renderStandaloneFreelanceSite() + bubbleHtml;
      wireFreelanceHandlers();
      if (bubbleHtml) wireFloatingBubbleHandlers();
  if (prevFocusId === "msgInput" || prevFocusId === "searchInput") {
    const el = document.getElementById(prevFocusId);
    if (el) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange?.(len, len);
    }
  }
      return;
    }
    root.innerHTML = renderAuthScreen() + bubbleHtml;
    wireAuthHandlers();
    if (state.authTab === "link" && state.webLinkSession?.qrPayload) {
      const canvas = document.getElementById("webLinkQrCanvas");
      drawQrToCanvas(canvas, state.webLinkSession.qrPayload, 220);
    }
    if (bubbleHtml) wireFloatingBubbleHandlers();
  if (prevFocusId === "msgInput" || prevFocusId === "searchInput") {
    const el = document.getElementById(prevFocusId);
    if (el) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange?.(len, len);
    }
  }
    return;
  }

  const isDesktop = window.innerWidth >= 820;
  if (isDesktop) {
    root.innerHTML = `
      <div class="desktop-shell">
        <div class="sidebar-pane">${renderChatList()}</div>
        <div class="chat-pane" id="chatDropZone">
          ${state.activeChat ? renderChatDetail() : renderEmptyDesktopPane()}
        </div>
      </div>
      ${bubbleHtml}
    `;
    wireChatListHandlers();
    if (state.activeChat) wireChatDetailHandlers();
  } else if (state.activeChat) {
    root.innerHTML = `<div class="chat-pane" id="chatDropZone">${renderChatDetail()}</div>` + bubbleHtml;
    wireChatDetailHandlers();
  } else {
    root.innerHTML = `<div class="sidebar-pane">${renderChatList()}</div>` + bubbleHtml;
    wireChatListHandlers();
  }
  if (bubbleHtml) wireFloatingBubbleHandlers();
  if (prevFocusId === "msgInput" || prevFocusId === "searchInput") {
    const el = document.getElementById(prevFocusId);
    if (el) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange?.(len, len);
    }
  }

  if (state.inviteModalOpen && state.activeInvite && !state.activeInvite.used) {
    const canvas = document.getElementById("inviteQrCanvas");
    drawQrToCanvas(canvas, `worldchat://invite/${state.activeInvite.code}`, 200);
  }
}

function renderEmptyDesktopPane() {
  return `
    <div class="empty-desktop-pane">
      <div class="logo-circle" style="width:82px;height:82px;font-size:38px">🛡️</div>
      <h2 style="margin:6px 0">Makers Guild Web</h2>
      <p class="muted" style="max-width:420px;line-height:1.5">
        Your phone and laptop are synced with End-to-End Encryption.<br/>
        Select any chat or open <strong>Saved Messages</strong> on the left to send APKs, files (up to 120 MB), photos, videos, or messages straight to your phone.
      </p>
    </div>
  `;
}

function renderAuthScreen() {
  const v = state.verifiedInvite;
  const linkSess = state.webLinkSession;
  return `
    <div class="auth-wrap">
      <div class="logo-circle">🛡️</div>
      <h2 class="center" style="margin:0 0 4px">Makers Guild Web</h2>
      <p class="center muted" style="margin:0">🔒 End-to-End Encrypted • Same Account on Phone & Chrome</p>

      <div class="pill-row">
        <button class="pill-btn ${state.authTab === "link" ? "active" : ""}" id="tabLink">Link QR</button>
        <button class="pill-btn ${state.authTab === "login" ? "active" : ""}" id="tabLogin">PIN Sign In</button>
        <button class="pill-btn ${state.authTab === "register" ? "active" : ""}" id="tabReg">Invite QR</button>
      </div>

      ${
        state.authTab === "link"
          ? `
        <div class="card center">
          <strong>Log in via Phone (WhatsApp Web style)</strong>
          <p class="muted" style="margin:6px 0 12px;line-height:1.45">
            1. Open <strong>Makers Guild</strong> on your phone<br/>
            2. Tap <strong>⋮ → Linked devices</strong> (or <strong>Settings → Linked devices</strong>)<br/>
            3. Scan this QR code to sync both devices simultaneously
          </p>
          ${
            linkSess?.status === "PENDING"
              ? `<div class="qr-link-box">
                   <canvas id="webLinkQrCanvas"></canvas>
                 </div>
                 <div class="muted" style="font-size:12px">Waiting for phone scan • E2EE key transfer</div>
                 <button class="btn-outline" id="refreshWebQrBtn" style="margin-top:10px">Refresh QR Code</button>`
              : `<div class="muted" style="padding:24px 0">Generating secure QR code...</div>
                 <button class="btn-outline" id="refreshWebQrBtn">Generate QR Code</button>`
          }
        </div>
      `
          : state.authTab === "register"
          ? `
        <div class="card ${v ? "verified" : ""}">
          ${
            v
              ? `<strong>✓ Invite QR Verified (${esc(v.code)})</strong><br><small>Granted by ${esc(v.createdByName)}</small>
                 <button class="btn-outline" id="rescanBtn" style="margin-top:10px">Scan Different QR</button>`
              : `<div class="center">
                   <strong>Step 1: Scan Customer Invite QR</strong>
                   <p class="muted">Ask an existing Makers Guild customer to open their Invite QR Code and scan it below.</p>
                   <button class="btn" id="scanBtn">Scan Invite QR Code</button>
                   <label class="btn-outline" style="display:block;margin-top:8px;text-align:center">
                     Upload QR Photo
                     <input type="file" id="qrPhotoInput" accept="image/*" hidden />
                   </label>
                 </div>`
          }
          ${
            state.scannerOpen
              ? `<div style="margin-top:10px">
                   <video id="qrVideo" class="scanner-video" playsinline muted></video>
                   <button class="btn-outline" id="closeScanBtn" style="margin-top:8px">Cancel Camera</button>
                 </div>`
              : ""
          }
        </div>
        ${
          v
            ? `<div class="card">
                 <input class="field" id="regName" placeholder="Your Name (e.g. Aarav Patel)" />
                 <input class="field" id="regUser" placeholder="Username (optional, e.g. @aarav)" />
                 <input class="field" id="regPhone" type="tel" placeholder="Mobile Number" />
                 <input class="field" id="regEmail" type="email" placeholder="Email ID" />
                 <input class="field" id="regPin" type="password" placeholder="Create Password / PIN (min 4 chars)" />
                 <button class="btn" id="createAccBtn" ${state.authLoading ? "disabled" : ""}>
                   ${state.authLoading ? "Creating..." : "Create Permanent Account"}
                 </button>
               </div>`
            : ""
        }
      `
          : `
        <div class="card">
          <p class="muted" style="margin-top:0;font-size:12px">Note: Using <strong>Link QR</strong> keeps your phone &amp; laptop encryption keys identical. PIN Sign In creates a fresh key on this browser.</p>
          <input class="field" id="loginId" placeholder="Mobile Number or Email ID" />
          <input class="field" id="loginPin" type="password" placeholder="Password / PIN" />
          <button class="btn" id="loginBtn" ${state.authLoading ? "disabled" : ""}>
            ${state.authLoading ? "Signing in..." : "Sign In"}
          </button>
        </div>
      `
      }

      ${state.authError ? `<div class="error-box">${esc(state.authError)}</div>` : ""}
      <button class="btn-outline" id="openPublicFreelanceBtn" style="margin-top:12px">💼 Browse Worldwide Freelancing Board</button>
    </div>
  `;
}

function renderChatList() {
  const saved = {
    id: "saved_messages",
    isSavedMessages: true,
    title: "Saved Messages",
    folder: "PERSONAL",
    lastMessagePreview: state.savedRoomSummary?.lastMessagePreview || "Send APKs, files & notes between Laptop and Phone",
    lastMessageTime: state.savedRoomSummary?.lastMessageTime || 0,
    lastSenderId: state.savedRoomSummary?.lastSenderId || "",
  };
  const roomChats = state.rooms.length > 0
    ? state.rooms
    : [
        {
          id: "room_lobby",
          title: "Makers Guild Global Lobby",
          folder: "GROUPS",
          lastMessagePreview: "End-to-end encrypted group room",
          lastMessageTime: 0,
        },
      ];
  const all = [saved, ...state.directChats, ...roomChats];
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = all.filter((c) => {
    const okFolder = state.folder === "ALL" || c.folder === state.folder;
    const okQ =
      !q ||
      c.title.toLowerCase().includes(q) ||
      (c.lastMessagePreview || "").toLowerCase().includes(q);
    return okFolder && okQ;
  });

  return `
    <div class="topbar">
      <button class="icon-btn" id="menuBtn">☰</button>
      <div class="topbar-title">
        ${
          state.searchOpen
            ? `<input id="searchInput" class="field" style="margin:0;padding:7px 10px" placeholder="Search chats..." value="${esc(state.searchQuery)}" />`
            : `<h1>Makers Guild</h1><div class="sub">E2EE Linked • ${esc(state.profile.username)}</div>`
        }
      </div>
      <button class="icon-btn" id="qrBtn" title="Invite QR">⊞</button>
      <button class="icon-btn" id="searchToggleBtn">${state.searchOpen ? "✕" : "🔍"}</button>
    </div>

    <div class="tabs" style="overflow-x:auto">
      ${["ALL", "PERSONAL", "GROUPS", "CHANNELS", "FREELANCE"]
        .map(
          (f) => `<button class="tab-btn ${state.folder === f ? "active" : ""}" data-folder="${f}">
            ${f[0] + f.slice(1).toLowerCase()}
          </button>`
        )
        .join("")}
    </div>

    <div class="scroll-area">
      ${
        state.folder === "FREELANCE"
          ? renderFreelancingBoardHtml()
          : filtered.length === 0
          ? `<p class="center muted" style="padding:36px">No chats yet. Tap ✎ to find an account!</p>`
          : filtered
              .map((c) => {
                const peer = c.peerUserId
                  ? state.directoryUsers.find((u) => u.userId === c.peerUserId)
                  : null;
                const displayTitle = c.peerUserId ? resolveSavedContactName(c.peerPhone || peer?.phone || "") : c.title;
                const avatarHtml = c.isSavedMessages
                  ? `<div class="avatar" style="width:48px;height:48px;font-size:20px;background:#2AABEE">🔖</div>`
                  : renderAvatarHtml({
                      name: displayTitle,
                      photoBase64: c.photoBase64 || peer?.photoBase64 || "",
                      bg: c.peerUserId ? "#8B5CF6" : "#22C55E",
                      sizePx: 48,
                      online: Boolean(peer?.online),
                    });
                return `
          <div class="chat-row" data-chat-id="${esc(c.id)}">
            ${avatarHtml}
            <div class="chat-main">
              <div class="chat-top">
                <span class="chat-name">${esc(displayTitle)}</span>
                <span class="chat-time">
                  ${
                    c.lastSenderId === state.profile.userId && c.peerUserId
                      ? `<span class="${c.lastMessageStatus === "READ" ? "tick-read" : ""}">✓✓</span> `
                      : ""
                  }${fmtTime(c.lastMessageTime)}
                </span>
              </div>
              <div class="chat-preview">${esc(c.lastMessagePreview)}</div>
            </div>
          </div>`;
              })
              .join("")
      }
    </div>

    ${state.folder !== "FREELANCE" ? `<button class="fab" id="newChatFab">✎</button>` : ""}
    ${state.contactsOpen ? renderContactsModal() : ""}
    ${state.inviteModalOpen ? renderInviteModal() : ""}
    ${state.profileModalOpen ? renderProfileModal() : ""}
    ${renderFreelanceModalsHtml()}
  `;
}

function renderChatDetail() {
  const c = state.activeChat;
  const peer = c.peerUserId
    ? state.directoryUsers.find((u) => u.userId === c.peerUserId)
    : null;
  const isSaved = c.id === "saved_messages";
  const headerName = c.peerUserId ? resolveSavedContactName(c.peerPhone || peer?.phone || "") : c.title;
  const headerSub = isSaved
    ? "Synced between Laptop & Phone • Max 120 MB files"
    : c.peerUserId
    ? (c.peerPhone || peer?.phone || (peer?.online ? "online" : ""))
    : (c.subtitle || "group");
  const isDesktop = window.innerWidth >= 820;
  return `
    <div class="topbar">
      ${!isDesktop ? `<button class="icon-btn" id="backBtn">←</button>` : ""}
      ${
        isSaved
          ? `<div class="avatar" style="width:36px;height:36px;font-size:17px;background:#2AABEE">🔖</div>`
          : renderAvatarHtml({
              name: headerName,
              photoBase64: c.photoBase64 || peer?.photoBase64 || "",
              bg: c.peerUserId ? "#8B5CF6" : "#22C55E",
              sizePx: 36,
              online: Boolean(peer?.online),
            })
      }
      <div class="topbar-title">
        <h1>${esc(headerName)}</h1>
        <div class="sub">${esc(headerSub)}</div>
      </div>
      ${
        c.peerUserId
          ? `<button class="icon-btn" id="voiceCallBtn">📞</button>
             <button class="icon-btn" id="videoCallBtn">📹</button>`
          : ""
      }
    </div>

    <div class="messages-list" id="messagesList">
      <div class="e2ee-pill">🔒 Messages are end-to-end encrypted</div>
      ${state.messages
        .map((m, idx) => {
          const prev = idx > 0 ? state.messages[idx - 1] : null;
          const datePill =
            !prev || !isSameDayTs(prev.timestamp, m.timestamp)
              ? `<div class="date-divider">${esc(fmtDateDivider(m.timestamp))}</div>`
              : "";
          let bodyHtml = "";
          if (m.messageType === "DELETED") {
            bodyHtml = `<div class="muted" style="font-style:italic">🚫 Deleted message</div>`;
          } else if (m.messageType === "AUDIO" && m.audioUrl) {
            bodyHtml = `<div class="voice-box"><audio controls src="${m.audioUrl}"></audio></div>`;
          } else if (m.imageDataUrl) {
            bodyHtml = `<img class="media-photo" data-photo-src="${m.imageDataUrl}" src="${m.imageDataUrl}" alt="Photo" />${
              m.text ? `<div style="margin-top:4px">${esc(m.text)}</div>` : ""
            }`;
          } else if (m.fileAttachment) {
            const isApk = m.fileAttachment.name.toLowerCase().endsWith(".apk");
            const isVid = (m.fileAttachment.mimeType || "").startsWith("video/");
            if (isVid) {
              bodyHtml = `<video controls style="max-width:260px;max-height:240px;border-radius:10px;display:block" src="${m.fileAttachment.url}"></video>`;
            } else {
              bodyHtml = `<div class="file-card">
                <div class="file-card-icon">${isApk ? "📦" : "📎"}</div>
                <div class="file-card-meta">
                  <div class="file-card-name">${esc(m.fileAttachment.name)}</div>
                  <div class="file-card-sub">${esc(fmtFileSize(m.fileAttachment.size))}</div>
                </div>
                <a class="file-dl-btn" href="${m.fileAttachment.url}" download="${esc(m.fileAttachment.name)}" onclick="event.stopPropagation()">Save</a>
              </div>`;
            }
          } else if (m.chunkFile) {
            const isApk = m.chunkFile.name.toLowerCase().endsWith(".apk");
            const isDl = state.downloadingMsgIds.has(m.id);
            bodyHtml = `<div class="file-card">
              <div class="file-card-icon">${isApk ? "📦" : "📎"}</div>
              <div class="file-card-meta">
                <div class="file-card-name">${esc(m.chunkFile.name)}</div>
                <div class="file-card-sub">${esc(fmtFileSize(m.chunkFile.totalBytes))} • Encrypted</div>
              </div>
              <button class="file-dl-btn chunk-dl-btn" data-chunk-msg="${esc(m.id)}" ${isDl ? "disabled" : ""}>${
                isDl ? "..." : "Download"
              }</button>
            </div>`;
          } else {
            bodyHtml = `<div style="white-space:pre-wrap;word-break:break-word">${esc(m.text)}</div>`;
          }
          return `${datePill}
        <div class="bubble-wrap ${m.isFromMe ? "me" : "them"}">
          <div class="bubble" data-msg-id="${esc(m.id)}">
            ${!m.isFromMe && !c.peerUserId && !isSaved ? `<div style="font-size:12px;font-weight:700;color:#2AABEE">${esc(m.senderName)}</div>` : ""}
            ${
              m.replyToPreview
                ? `<div class="reply-quote"><strong>${esc(m.replyToSender || "Reply")}</strong><div>${esc(m.replyToPreview)}</div></div>`
                : ""
            }
            ${bodyHtml}
            <div class="bubble-meta">
              ${fmtTime(m.timestamp)}
              ${
                m.isFromMe && m.messageType !== "DELETED"
                  ? `<span class="${m.status === "READ" ? "tick-read" : ""}">✓✓</span>`
                  : ""
              }
            </div>
          </div>
          ${m.messageType !== "DELETED" && m.reactionEmoji ? `<button class="reaction-pill" data-react-id="${esc(m.id)}" data-emoji="${esc(m.reactionEmoji)}">${esc(m.reactionEmoji)} 1</button>` : ""}
        </div>`;
        })
        .join("")}
    </div>

    <div class="composer">
      <div class="upload-banner" id="uploadBanner" style="display:${state.uploadProgress ? "block" : "none"}">${esc(state.uploadProgress)}</div>
      ${
        state.emojiPickerOpen
          ? `<div class="emoji-popover">
               ${WEB_EMOJIS.map((em) => `<button class="emoji-cell" data-ins-emoji="${em}">${em}</button>`).join("")}
             </div>`
          : ""
      }
      ${
        state.replyTo
          ? `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 6px 8px;font-size:12px">
               <span>Replying to <strong>${esc(state.replyTo.senderName)}</strong>: ${esc(state.replyTo.text || state.replyTo.fileAttachment?.name || state.replyTo.chunkFile?.name || "Attachment")}</span>
               <button class="icon-btn" style="width:26px;height:26px" id="cancelReplyBtn">✕</button>
             </div>`
          : ""
      }
      <div class="composer-row">
        ${
          state.recording
            ? `<button class="icon-btn" id="cancelRecBtn" style="color:var(--danger)">🗑</button>
               <div class="field" style="margin:0;flex:1;color:#ef4444;font-weight:600">● Recording 0:${String(state.recordingSec).padStart(2, "0")} / 0:45</div>
               <button class="send-btn" id="sendRecBtn">➤</button>`
            : `<button class="icon-btn" id="attachBtn" title="Attach APK, file, photo, or video">📎</button>
               <input type="file" id="attachInput" hidden />
               <button class="icon-btn" id="emojiBtn" title="Emojis">😊</button>
               <input id="msgInput" value="${esc(state.draftText)}" placeholder="${c.folder === "CHANNELS" ? "Broadcast" : "Message or drop APK/file here..."}" autocomplete="off" />
               <button class="send-btn" id="micOrSendBtn">${state.draftText.trim() ? "➤" : "🎤"}</button>`
        }
      </div>
    </div>

    ${
      state.reactionTarget
        ? `<div class="modal-backdrop" id="reactBackdrop">
             <div class="sheet">
               <h3 style="margin-top:0">Message Options</h3>
               <div class="pill-row">
                 ${["👍", "❤️", "🔥", "😂", "👏"].map((e) => `<button class="pill-btn react-pick" data-emoji="${e}">${e}</button>`).join("")}
               </div>
               <button class="btn-outline" id="copyMsgBtn" style="margin-bottom:8px">Copy Text</button>
               <button class="btn" id="replyPickBtn">Reply</button>
               ${
                 state.reactionTarget.isFromMe && state.reactionTarget.messageType !== "DELETED"
                   ? `<button class="btn-outline btn-danger" id="delEveryoneBtn" style="margin-top:8px">Delete for Everyone</button>`
                   : ""
               }
               <button class="btn-outline" id="delForMeBtn" style="margin-top:8px">Delete for Me</button>
               <button class="btn-outline" id="closeReactBtn" style="margin-top:8px">Close</button>
             </div>
           </div>`
        : ""
    }
    ${
      state.viewingPhotoSrc
        ? `<div class="own-photo-modal" id="viewingPhotoModal">
             <img src="${state.viewingPhotoSrc}" alt="Photo" />
           </div>`
        : ""
    }
  `;
}

function renderContactsModal() {
  const visible = getVisibleContacts();
  return `
    <div class="modal-backdrop" id="contactsBackdrop">
      <div class="sheet">
        <h3 style="margin-top:0">Saved Contacts on World Chat</h3>
        <p class="muted" style="margin-top:0;font-size:12px">Privacy mode: Only people whose mobile number you save appear here, under the name you saved.</p>
        <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap">
          <input class="field" id="addContactName" placeholder="Saved Name (e.g. Alex)" style="margin:0;flex:1;min-width:110px" />
          <input class="field" id="addContactPhone" placeholder="Phone (e.g. +91 98765...)" style="margin:0;flex:1.2;min-width:130px" />
          <button class="btn" id="addContactBtn" style="width:auto;margin:0;padding:0 14px">Save</button>
        </div>
        ${
          state.savedContacts.length > 0
            ? `<div class="saved-chip-row">
                ${state.savedContacts
                  .map(
                    (s, idx) =>
                      `<span class="saved-chip">${esc(s.name ? `${s.name} (${s.phone})` : s.phone)} <button class="rm-saved-contact" data-idx="${idx}" title="Remove">✕</button></span>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        <input class="field" id="dirSearchInput" placeholder="Filter by saved name or number..." />
        <div id="dirList">
          ${
            visible.length === 0
              ? `<p class="muted">${
                  state.savedContacts.length === 0
                    ? "Save a friend's name and number above to see them on World Chat."
                    : "None of your saved phone numbers are registered on World Chat yet."
                }</p>`
              : visible
                  .map(
                    (u) => `
              <div class="chat-row dir-user" data-uid="${esc(u.userId)}">
                ${renderAvatarHtml({
                  name: u.displayName,
                  photoBase64: u.photoBase64 || "",
                  bg: "#8B5CF6",
                  sizePx: 46,
                  online: u.online,
                })}
                <div class="chat-main">
                  <div class="chat-name">${esc(u.displayName)}</div>
                  <div class="chat-preview">${esc(u.phone)}</div>
                </div>
              </div>`
                  )
                  .join("")
          }
        </div>
        <button class="btn-outline" id="closeContactsBtn" style="margin-top:10px">Close</button>
      </div>
    </div>
  `;
}

function renderInviteModal() {
  const inv = state.activeInvite;
  return `
    <div class="modal-backdrop" id="inviteBackdrop">
      <div class="sheet center">
        <h3 style="margin-top:0">Customer Invite QR</h3>
        <p class="muted">New Android or iPhone users scan this one-time QR code to create a permanent account.</p>
        ${
          inv && !inv.used
            ? `<div style="background:#fff;display:inline-block;padding:12px;border-radius:16px;margin:8px 0">
                 <canvas id="inviteQrCanvas"></canvas>
                 <div style="color:#000;font-weight:700;margin-top:4px">${esc(inv.code)}</div>
               </div>`
            : inv && inv.used
            ? `<div class="card verified">✓ ${esc(inv.code)} was redeemed by ${esc(inv.usedByName)}!</div>`
            : ""
        }
        <button class="btn" id="genInviteBtn" style="margin-top:8px">Generate Invite QR Code</button>
        <button class="btn-outline" id="closeInviteBtn" style="margin-top:8px">Close</button>
      </div>
    </div>
  `;
}

function renderProfileModal() {
  const p = state.profile;
  return `
    <div class="modal-backdrop" id="profileBackdrop">
      <div class="sheet">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px">
          <div id="ownAvatarBtn" style="cursor:${p.photoBase64 ? "pointer" : "default"}">
            ${renderAvatarHtml({
              name: p.displayName,
              photoBase64: p.photoBase64 || "",
              bg: "#3390EC",
              sizePx: 58,
            })}
          </div>
          <div style="min-width:0;flex:1">
            <h3 style="margin:0">${esc(p.displayName)}</h3>
            <div class="muted" style="font-size:12px">${esc(p.username)} • ${esc(p.phone)}</div>
          </div>
          <label class="btn-outline" style="width:auto;padding:7px 11px;margin:0;font-size:12px;cursor:pointer">
            Photo
            <input type="file" id="profPhotoInput" accept="image/*" hidden />
          </label>
        </div>
        <p class="muted" style="margin-top:0;font-size:12px">${esc(p.email)}${p.photoBase64 ? " • Tap your photo above to view full screen" : ""}</p>
        <div class="pill-row">
          <button class="pill-btn ${!state.dark ? "active" : ""}" id="lightThemeBtn">Light</button>
          <button class="pill-btn ${state.dark ? "active" : ""}" id="darkThemeBtn">Night Theme</button>
        </div>
        <input class="field" id="profName" value="${esc(p.displayName)}" placeholder="Display Name" />
        <input class="field" id="profUser" value="${esc(p.username)}" placeholder="Username" />
        <input class="field" id="profBio" value="${esc(p.bio)}" placeholder="Bio" />
        <button class="btn" id="saveProfBtn">Save Profile</button>
        <button class="btn-outline btn-danger" id="signOutBtn" style="margin-top:10px">Sign Out</button>
        <button class="btn-outline" id="closeProfBtn" style="margin-top:8px">Close</button>
      </div>
    </div>
    ${
      state.ownPhotoFullOpen && p.photoBase64
        ? `<div class="own-photo-modal" id="ownPhotoFullModal">
             <img src="data:image/jpeg;base64,${esc(p.photoBase64)}" alt="Your Profile Photo" />
           </div>`
        : ""
    }
  `;
}

function renderCallScreen() {
  const c = state.call;
  const isVideo = c.callType === "VIDEO";
  const isIncoming = c.phase === "INCOMING_RINGING";
  return `
    <div class="call-screen">
      ${!isIncoming ? `<button class="call-back-btn" id="minCallBtn">← Back to Chat</button>` : ""}
      ${isVideo && !isIncoming ? `<video id="remoteVideo" class="remote-video" autoplay playsinline></video>` : ""}
      ${isVideo && !isIncoming ? `<video id="localVideo" class="local-video-pip" autoplay playsinline muted></video>` : ""}
      <div class="call-header">
        <h2 style="margin:0 0 6px">${esc(c.peerName || "World Chat User")}</h2>
        <div style="opacity:0.85">${esc(c.note || c.phase)}</div>
      </div>
      ${
        isIncoming
          ? `<div class="call-controls">
               <button class="call-circle" id="rejectCallBtn" style="background:#ef4444">✕</button>
               <button class="call-circle" id="acceptCallBtn" style="background:#22c55e">📞</button>
             </div>`
          : `<div class="call-controls">
               <button class="call-circle" id="muteCallBtn" style="background:${c.isMuted ? "#475569" : "#334155"}">${c.isMuted ? "🔇" : "🎤"}</button>
               ${isVideo ? `<button class="call-circle" id="toggleVidBtn" style="background:${c.isVideoEnabled ? "#334155" : "#475569"}">${c.isVideoEnabled ? "📹" : "🚫"}</button>` : ""}
               <button class="call-circle" id="endCallBtn" style="background:#ef4444">📵</button>
             </div>`
      }
    </div>
  `;
}

function wireAuthHandlers() {
  document.getElementById("tabLink")?.addEventListener("click", () => {
    state.authTab = "link";
    state.authError = "";
    stopCameraScanner();
    if (!state.webLinkSession || state.webLinkSession.status !== "PENDING") {
      startWebLinkSession();
    } else {
      render();
    }
  });
  document.getElementById("refreshWebQrBtn")?.addEventListener("click", () => {
    state.authError = "";
    startWebLinkSession();
  });
  document.getElementById("tabReg")?.addEventListener("click", () => {
    state.authTab = "register";
    state.authError = "";
    stopPendingWebLink();
    render();
  });
  document.getElementById("tabLogin")?.addEventListener("click", () => {
    state.authTab = "login";
    state.authError = "";
    stopCameraScanner();
    stopPendingWebLink();
    render();
  });
  document.getElementById("scanBtn")?.addEventListener("click", startCameraScanner);
  document.getElementById("rescanBtn")?.addEventListener("click", () => {
    state.verifiedInvite = null;
    startCameraScanner();
  });
  document.getElementById("closeScanBtn")?.addEventListener("click", stopCameraScanner);
  document.getElementById("qrPhotoInput")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file || !window.jsQR) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = window.jsQR(data.data, data.width, data.height);
      if (found?.data) verifyInviteCode(found.data);
      else {
        state.authError = "No QR code detected in that photo.";
        render();
      }
    };
    img.src = URL.createObjectURL(file);
  });
  document.getElementById("createAccBtn")?.addEventListener("click", () => {
    registerWithInvite({
      name: document.getElementById("regName").value,
      username: document.getElementById("regUser").value,
      phone: document.getElementById("regPhone").value,
      email: document.getElementById("regEmail").value,
      pin: document.getElementById("regPin").value,
    });
  });
  document.getElementById("loginBtn")?.addEventListener("click", () => {
    signInExisting({
      identifier: document.getElementById("loginId").value,
      pin: document.getElementById("loginPin").value,
    });
  });
  document.getElementById("openPublicFreelanceBtn")?.addEventListener("click", () => {
    state.freelancePublicPage = true;
    startFreelanceListeners();
    render();
  });
}

function wireChatListHandlers() {
  document.getElementById("menuBtn")?.addEventListener("click", () => {
    state.profileModalOpen = true;
    render();
  });
  document.getElementById("qrBtn")?.addEventListener("click", () => {
    state.inviteModalOpen = true;
    if (!state.activeInvite) {
      state.activeInvite = state.myInvites.find((i) => !i.used) || null;
    }
    render();
  });
  document.getElementById("searchToggleBtn")?.addEventListener("click", () => {
    state.searchOpen = !state.searchOpen;
    if (!state.searchOpen) state.searchQuery = "";
    render();
  });
  document.getElementById("searchInput")?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    render();
    const inp = document.getElementById("searchInput");
    inp?.focus();
  });
  document.querySelectorAll("[data-folder]").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.folder = btn.dataset.folder;
      render();
    })
  );
  document.querySelectorAll("[data-chat-id]").forEach((row) =>
    row.addEventListener("click", () => {
      const id = row.dataset.chatId;
      if (id === "saved_messages") {
        openChat({ id: "saved_messages", title: "Saved Messages", folder: "PERSONAL" });
      } else if (id === "room_lobby") {
        openChat({ id: "room_lobby", title: "Makers Guild Global Lobby", subtitle: "Encrypted group" });
      } else {
        const found = state.directChats.find((c) => c.id === id) || state.rooms.find((r) => r.id === id);
        if (found) openChat(found);
      }
    })
  );
  document.getElementById("newChatFab")?.addEventListener("click", () => {
    state.contactsOpen = true;
    render();
  });
  document.getElementById("closeContactsBtn")?.addEventListener("click", () => {
    state.contactsOpen = false;
    render();
  });
  document.getElementById("addContactBtn")?.addEventListener("click", () => {
    const rawName = document.getElementById("addContactName")?.value.trim() || "";
    const rawPhone = document.getElementById("addContactPhone")?.value.trim() || "";
    if (phoneMatchKeys(rawPhone).length === 0) return;
    if (!state.savedContacts.some((c) => phoneMatchKeys(c.phone).some((k) => phoneMatchKeys(rawPhone).includes(k)))) {
      state.savedContacts = [...state.savedContacts, { name: rawName, phone: rawPhone }];
      saveSavedContactsLocal(state.savedContacts);
    }
    render();
  });
  document.querySelectorAll(".rm-saved-contact").forEach((btn) =>
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.idx);
      state.savedContacts = state.savedContacts.filter((_, i) => i !== idx);
      saveSavedContactsLocal(state.savedContacts);
      render();
    })
  );
  document.getElementById("dirSearchInput")?.addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll(".dir-user").forEach((el) => {
      el.style.display = el.textContent.toLowerCase().includes(q) ? "flex" : "none";
    });
  });
  document.querySelectorAll(".dir-user").forEach((el) =>
    el.addEventListener("click", () => {
      const u = getVisibleContacts().find((x) => x.userId === el.dataset.uid);
      if (!u) return;
      state.contactsOpen = false;
      openChat({
        id: `dm_${u.userId}`,
        peerUserId: u.userId,
        title: u.displayName,
        subtitle: u.phone,
        peerPhone: u.phone,
        peerEmail: "",
        peerPublicKey: u.publicKey,
      });
    })
  );
  document.getElementById("genInviteBtn")?.addEventListener("click", generateInviteCode);
  document.getElementById("closeInviteBtn")?.addEventListener("click", () => {
    state.inviteModalOpen = false;
    render();
  });
  document.getElementById("lightThemeBtn")?.addEventListener("click", () => {
    state.dark = false;
    localStorage.setItem("worldchat_dark", "0");
    render();
  });
  document.getElementById("darkThemeBtn")?.addEventListener("click", () => {
    state.dark = true;
    localStorage.setItem("worldchat_dark", "1");
    render();
  });
  document.getElementById("ownAvatarBtn")?.addEventListener("click", () => {
    if (state.profile?.photoBase64) {
      state.ownPhotoFullOpen = true;
      render();
    }
  });
  document.getElementById("ownPhotoFullModal")?.addEventListener("click", () => {
    state.ownPhotoFullOpen = false;
    render();
  });
  document.getElementById("profPhotoInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.profile?.userId) return;
    try {
      const photoBase64 = await encodeImageFileToBase64(file);
      state.profile = { ...state.profile, photoBase64 };
      saveProfileLocal(state.profile);
      await setDoc(doc(db, "users", state.profile.userId), { photoBase64, lastSeen: Date.now() }, { merge: true });
      render();
    } catch (err) {
      alert(err.message || "Could not upload profile photo.");
    }
  });
  document.getElementById("saveProfBtn")?.addEventListener("click", async () => {
    const name = document.getElementById("profName").value.trim() || state.profile.displayName;
    const user = normalizeUsername(document.getElementById("profUser").value, name);
    const bio = document.getElementById("profBio").value.trim();
    state.profile = { ...state.profile, displayName: name, username: user, bio };
    saveProfileLocal(state.profile);
    await setDoc(doc(db, "users", state.profile.userId), { displayName: name, username: user, bio, lastSeen: Date.now() }, { merge: true });
    state.profileModalOpen = false;
    render();
  });
  document.getElementById("signOutBtn")?.addEventListener("click", async () => {
    const linkedId = state.profile?.linkedSessionId;
    stopCloudListeners();
    localStorage.removeItem(PREFS_KEY);
    state.profile = null;
    state.activeChat = null;
    state.profileModalOpen = false;
    if (linkedId) {
      updateDoc(doc(db, "web_link_sessions", linkedId), {
        status: "REVOKED",
        wrappedPayload: "",
        wrappedIv: "",
        lastActiveAt: Date.now(),
      }).catch(() => {});
    }
    render();
    startWebLinkSession();
  });
  document.getElementById("closeProfBtn")?.addEventListener("click", () => {
    state.profileModalOpen = false;
    render();
  });
  wireFreelanceHandlers();
}

function wireChatDetailHandlers() {
  document.getElementById("backBtn")?.addEventListener("click", () => {
    unsubMessages?.();
    unsubMessages = null;
    state.activeChat = null;
    render();
  });
  document.getElementById("voiceCallBtn")?.addEventListener("click", () => {
    const c = state.activeChat;
    callManager.startOutgoingCall(state.profile.userId, state.profile.displayName, c.peerUserId, c.title, "AUDIO");
  });
  document.getElementById("videoCallBtn")?.addEventListener("click", () => {
    const c = state.activeChat;
    callManager.startOutgoingCall(state.profile.userId, state.profile.displayName, c.peerUserId, c.title, "VIDEO");
  });
  const msgInput = document.getElementById("msgInput");
  const actionBtn = document.getElementById("micOrSendBtn");
  msgInput?.addEventListener("input", () => {
    state.draftText = msgInput.value;
    if (actionBtn) actionBtn.textContent = msgInput.value.trim() ? "➤" : "🎤";
  });
  msgInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && msgInput.value.trim()) {
      const txt = msgInput.value.trim();
      state.draftText = "";
      msgInput.value = "";
      sendTextOrAudio({ text: txt });
    }
  });
  actionBtn?.addEventListener("click", async () => {
    if (msgInput && msgInput.value.trim()) {
      const txt = msgInput.value.trim();
      state.draftText = "";
      msgInput.value = "";
      sendTextOrAudio({ text: txt });
      return;
    }
    // Start voice recording
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : "audio/webm";
      mediaRecorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 24000 });
      recordedChunks = [];
      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunks.push(ev.data);
      };
      mediaRecorder.start();
      recordStart = Date.now();
      state.recording = true;
      state.recordingSec = 0;
      recordTimer = setInterval(() => {
        state.recordingSec = Math.floor((Date.now() - recordStart) / 1000);
        if (state.recordingSec >= 45) finishRecording(true);
        else render();
      }, 1000);
      render();
    } catch {
      alert("Microphone permission is needed to record voice messages.");
    }
  });

  document.getElementById("cancelRecBtn")?.addEventListener("click", () => finishRecording(false));
  document.getElementById("sendRecBtn")?.addEventListener("click", () => finishRecording(true));
  document.getElementById("cancelReplyBtn")?.addEventListener("click", () => {
    state.replyTo = null;
    render();
  });

  document.getElementById("attachBtn")?.addEventListener("click", () => {
    document.getElementById("attachInput")?.click();
  });
  document.getElementById("attachInput")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) {
      const caption = msgInput?.value.trim() || "";
      if (msgInput) msgInput.value = "";
      sendTextOrAudio({ text: caption, file });
    }
  });
  document.getElementById("emojiBtn")?.addEventListener("click", () => {
    state.emojiPickerOpen = !state.emojiPickerOpen;
    render();
  });
  document.querySelectorAll("[data-ins-emoji]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const inp = document.getElementById("msgInput");
      if (inp) {
        inp.value += btn.dataset.insEmoji;
        state.draftText = inp.value;
        inp.focus();
        const ab = document.getElementById("micOrSendBtn");
        if (ab) ab.textContent = inp.value.trim() ? "➤" : "🎤";
      }
    })
  );

  const dropZone = document.getElementById("chatDropZone");
  if (dropZone && state.activeChat) {
    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.classList.add("drag-active");
    });
    dropZone.addEventListener("dragleave", () => {
      dropZone.classList.remove("drag-active");
    });
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.classList.remove("drag-active");
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        sendTextOrAudio({ text: msgInput?.value.trim() || "", file });
        if (msgInput) msgInput.value = "";
      }
    });
  }

  document.querySelectorAll("[data-photo-src]").forEach((img) =>
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      state.viewingPhotoSrc = img.dataset.photoSrc;
      render();
    })
  );
  document.getElementById("viewingPhotoModal")?.addEventListener("click", () => {
    state.viewingPhotoSrc = null;
    render();
  });
  document.querySelectorAll("[data-chunk-msg]").forEach((btn) =>
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = state.messages.find((m) => m.id === btn.dataset.chunkMsg);
      if (target) downloadChunkedAttachment(target);
    })
  );

  document.querySelectorAll("[data-msg-id]").forEach((el) =>
    el.addEventListener("click", (e) => {
      if (["AUDIO", "VIDEO", "A", "BUTTON"].includes(e.target.tagName)) return;
      state.reactionTarget = state.messages.find((m) => m.id === el.dataset.msgId) || null;
      render();
    })
  );
  document.querySelectorAll(".react-pick").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const target = state.reactionTarget;
      state.reactionTarget = null;
      if (target) await toggleReaction(target, btn.dataset.emoji);
      render();
    })
  );
  document.querySelectorAll("[data-react-id]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const target = state.messages.find((m) => m.id === btn.dataset.reactId);
      if (target) await toggleReaction(target, btn.dataset.emoji);
    })
  );
  document.getElementById("copyMsgBtn")?.addEventListener("click", () => {
    const txt = state.reactionTarget?.text || state.reactionTarget?.fileAttachment?.name || state.reactionTarget?.chunkFile?.name || "";
    if (txt) navigator.clipboard?.writeText(txt).catch(() => {});
    state.reactionTarget = null;
    render();
  });
  document.getElementById("replyPickBtn")?.addEventListener("click", () => {
    state.replyTo = state.reactionTarget;
    state.reactionTarget = null;
    render();
  });
  document.getElementById("delEveryoneBtn")?.addEventListener("click", async () => {
    const target = state.reactionTarget;
    state.reactionTarget = null;
    render();
    if (target) {
      await deleteWebMessageForEveryone(target).catch((err) => alert(err.message || "Could not delete."));
    }
  });
  document.getElementById("delForMeBtn")?.addEventListener("click", () => {
    const target = state.reactionTarget;
    state.reactionTarget = null;
    if (target) {
      markDeletedForMeLocal(target.id);
      state.messages = state.messages.filter((m) => m.id !== target.id);
    }
    render();
  });
  document.getElementById("closeReactBtn")?.addEventListener("click", () => {
    state.reactionTarget = null;
    render();
  });
}

async function finishRecording(send) {
  if (recordTimer) clearInterval(recordTimer);
  recordTimer = null;
  const mr = mediaRecorder;
  mediaRecorder = null;
  state.recording = false;
  if (!mr) {
    render();
    return;
  }
  const durationSec = Math.max(1, state.recordingSec);
  mr.onstop = async () => {
    mr.stream.getTracks().forEach((t) => t.stop());
    if (!send || recordedChunks.length === 0) return;
    const blob = new Blob(recordedChunks, { type: mr.mimeType || "audio/mp4" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const b64 = bytesToBase64(bytes);
    await sendTextOrAudio({ text: "Voice message", messageType: "AUDIO", audioBase64: b64, audioDurationSec: durationSec });
  };
  mr.stop();
  render();
}

async function toggleReaction(msg, emoji) {
  const next = msg.reactionEmoji === emoji ? null : emoji;
  const c = state.activeChat;
  if (c.peerUserId) {
    const pId = directPairId(state.profile.userId, c.peerUserId);
    await updateDoc(doc(db, "direct_chats", pId, "messages", msg.id), { reactionEmoji: next });
  } else {
    const rId = c.id === "saved_messages" ? `saved_${state.profile.userId}` : c.id;
    await updateDoc(doc(db, "rooms", rId, "messages", msg.id), { reactionEmoji: next });
  }
}

function renderFloatingCallBubble() {
  const c = state.call;
  const isVideo = c.callType === "VIDEO";
  const posStyle = state.bubblePos
    ? `left:${state.bubblePos.x}px;top:${state.bubblePos.y}px;`
    : `right:14px;bottom:78px;`;
  return `
    <div class="call-bubble" id="floatingCallBubble" style="${posStyle}">
      ${
        isVideo
          ? `<video id="remoteVideo" class="remote-video" autoplay playsinline></video>
             <video id="localVideo" class="local-video-pip" autoplay playsinline muted></video>`
          : `<div style="height:100%;display:flex;align-items:center;justify-content:center;font-size:32px">📞</div>`
      }
      <div class="call-bubble-bar">
        <span class="call-bubble-name">${esc(c.peerName || "Call")}</span>
        <button class="call-bubble-btn" id="bubbleExpandBtn" style="background:rgba(255,255,255,0.22)" title="Expand">⤢</button>
        <button class="call-bubble-btn" id="bubbleEndBtn" style="background:#ef4444" title="End Call">✕</button>
      </div>
    </div>
  `;
}

function wireFloatingBubbleHandlers() {
  const el = document.getElementById("floatingCallBubble");
  if (!el) return;
  attachCallVideoElements();
  document.getElementById("bubbleExpandBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.callMinimized = false;
    render();
    attachCallVideoElements();
  });
  document.getElementById("bubbleEndBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    callManager.endCall(true, "");
  });

  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  const onDown = (clientX, clientY) => {
    const rect = el.getBoundingClientRect();
    dragging = true;
    moved = false;
    startX = clientX;
    startY = clientY;
    origLeft = rect.left;
    origTop = rect.top;
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.style.left = `${origLeft}px`;
    el.style.top = `${origTop}px`;
  };

  const onMove = (clientX, clientY) => {
    if (!dragging) return;
    const dx = clientX - startX;
    const dy = clientY - startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
    const maxX = Math.max(8, window.innerWidth - el.offsetWidth - 8);
    const maxY = Math.max(8, window.innerHeight - el.offsetHeight - 8);
    const nextX = Math.min(maxX, Math.max(8, origLeft + dx));
    const nextY = Math.min(maxY, Math.max(8, origTop + dy));
    state.bubblePos = { x: nextX, y: nextY };
    el.style.left = `${nextX}px`;
    el.style.top = `${nextY}px`;
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    if (!moved) {
      state.callMinimized = false;
      render();
      attachCallVideoElements();
    }
  };

  el.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    onDown(e.clientX, e.clientY);
    el.setPointerCapture?.(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => onMove(e.clientX, e.clientY));
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", () => { dragging = false; });
}

function wireCallHandlers() {
  document.getElementById("minCallBtn")?.addEventListener("click", minimizeCallToChat);
  document.getElementById("acceptCallBtn")?.addEventListener("click", () => callManager.acceptIncomingCall());
  document.getElementById("rejectCallBtn")?.addEventListener("click", () => callManager.rejectIncomingCall());
  document.getElementById("muteCallBtn")?.addEventListener("click", () => callManager.toggleMute());
  document.getElementById("toggleVidBtn")?.addEventListener("click", () => callManager.toggleVideo());
  document.getElementById("endCallBtn")?.addEventListener("click", () => callManager.endCall(true, ""));
  attachCallVideoElements();
}

function renderFreelancingBoardHtml() {
  const q = state.searchQuery.trim().toLowerCase();
  const team = isTeamMember();
  const approved = state.freelanceJobs
    .filter((j) => j.status === "APPROVED")
    .filter((j) => !q || `${j.title} ${j.description} ${j.skills}`.toLowerCase().includes(q));
  const pendingCount =
    state.freelanceJobs.filter((j) => j.status === "PENDING").length +
    state.freelanceApps.filter((a) => a.status === "PENDING_REVIEW").length;

  return `
    <div style="padding:12px">
      <div class="freelance-card" style="background:var(--surface-alt)">
        <h3 style="margin:0 0 4px">💼 World Chat Freelancing Channel</h3>
        <p class="muted" style="margin:0 0 10px;font-size:12px">Worldwide verified work opportunities. Only our Team approves work posts, verifies resumes, and shares selected profiles with work providers.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" id="openSubmitWorkBtn" style="flex:1;margin:0">+ Submit Work</button>
          <button class="btn-outline" id="openTeamPortalBtn" style="flex:1;margin:0">🛡️ Team Portal${team && pendingCount > 0 ? ` (${pendingCount})` : ""}</button>
        </div>
      </div>
      ${
        approved.length === 0
          ? `<p class="center muted" style="padding:32px">No approved freelance jobs published yet.</p>`
          : approved
              .map(
                (j) => `
          <div class="freelance-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <strong>${esc(j.title)}</strong>
              <span class="badge-pill">Verified Work</span>
            </div>
            ${
              j.budget || j.location
                ? `<div style="font-size:12px;color:var(--primary);font-weight:600;margin-top:4px">${esc(
                    [j.budget ? `Budget: ${j.budget}` : "", j.location].filter(Boolean).join(" • ")
                  )}</div>`
                : ""
            }
            ${j.skills ? `<div class="muted" style="font-size:12px;margin-top:4px">Skills: ${esc(j.skills)}</div>` : ""}
            <p style="margin:8px 0;font-size:14px">${esc(j.description)}</p>
            <button class="btn apply-job-btn" data-job-id="${esc(j.jobId)}">Apply & Attach Resume</button>
          </div>`
              )
              .join("")
      }
    </div>
  `;
}

function renderStandaloneFreelanceSite() {
  return `
    <div class="topbar">
      <button class="icon-btn" id="backFromPublicFreelanceBtn">←</button>
      <div class="topbar-title">
        <h1>World Chat Freelancing</h1>
        <div class="sub">Dedicated Worldwide Job Board</div>
      </div>
    </div>
    <div class="scroll-area">
      ${renderFreelancingBoardHtml()}
    </div>
    ${renderFreelanceModalsHtml()}
  `;
}

function renderFreelanceModalsHtml() {
  const team = isTeamMember();
  const cfg = state.freelanceTeam || { teamPhones: [], teamCode: "" };
  const hasCfg = cfg.teamPhones.length > 0 || Boolean(cfg.teamCode);

  const submitModal = state.submitJobOpen
    ? `<div class="modal-backdrop">
         <div class="sheet">
           <h3 style="margin-top:0">${state.editJob ? "Edit Work Post" : "Submit Freelance Work"}</h3>
           <input class="field" id="jobTitleIn" placeholder="Work / Job Title *" value="${esc(state.editJob?.title || "")}" />
           <input class="field" id="jobBudgetIn" placeholder="Budget / Pay (e.g. $200)" value="${esc(state.editJob?.budget || "")}" />
           <input class="field" id="jobLocIn" placeholder="Location" value="${esc(state.editJob?.location || "Remote / Worldwide")}" />
           <input class="field" id="jobSkillsIn" placeholder="Required Skills" value="${esc(state.editJob?.skills || "")}" />
           ${
             !state.profile
               ? `<input class="field" id="jobProvNameIn" placeholder="Your Name *" />
                  <input class="field" id="jobProvPhoneIn" placeholder="Your Phone Number *" />`
               : ""
           }
           <textarea class="field" id="jobDescIn" rows="3" placeholder="Work Description *">${esc(state.editJob?.description || "")}</textarea>
           ${
             team && !state.editJob
               ? `<label style="display:flex;align-items:center;gap:8px;margin-bottom:10px;font-size:13px">
                    <input type="checkbox" id="jobAutoApproveIn" checked /> Approve & publish worldwide now
                  </label>`
               : `<p class="muted" style="font-size:12px">Your post will be reviewed by our Team before going live worldwide.</p>`
           }
           <button class="btn" id="saveJobModalBtn">${state.editJob ? "Save Changes" : "Submit Work"}</button>
           <button class="btn-outline" id="closeJobModalBtn" style="margin-top:8px">Cancel</button>
         </div>
       </div>`
    : "";

  const applyModal = state.applyJob
    ? `<div class="modal-backdrop">
         <div class="sheet">
           <h3 style="margin-top:0">Apply: ${esc(state.applyJob.title)}</h3>
           <input class="field" id="appNameIn" placeholder="Your Full Name *" value="${esc(state.profile?.displayName || "")}" />
           <input class="field" id="appPhoneIn" placeholder="Phone Number *" value="${esc(state.profile?.phone || "")}" />
           <input class="field" id="appSkillsIn" placeholder="Your Skills & Experience" />
           <input class="field" id="appPayIn" placeholder="Expected Rate / Pay" />
           <textarea class="field" id="appNoteIn" rows="2" placeholder="Message / Work Details"></textarea>
           <label class="btn-outline" style="display:block;text-align:center;margin-bottom:8px;cursor:pointer">
             <span id="appResumeLabel">Attach Resume (PDF/DOC/IMG, max 320 KB)</span>
             <input type="file" id="appResumeIn" accept=".pdf,.doc,.docx,.txt,image/*" hidden />
           </label>
           <button class="btn" id="submitAppBtn">Submit Application</button>
           <button class="btn-outline" id="closeAppModalBtn" style="margin-top:8px">Cancel</button>
         </div>
       </div>`
    : "";

  const teamModal = state.teamPortalOpen
    ? `<div class="modal-backdrop">
         <div class="sheet">
           <h3 style="margin-top:0">🛡️ Builder & Team Approval Portal</h3>
           ${
             !team
               ? `<p class="muted" style="font-size:13px">${
                   hasCfg
                     ? "Only authorized Builder & Team members can approve jobs, verify resumes, and share candidates with work providers."
                     : "Setup: In Firebase Console -> Firestore -> app_config -> freelance_team, set teamPhones or teamCode."
                 }</p>
                 ${
                   hasCfg
                     ? `<input class="field" id="teamCodeIn" type="password" placeholder="Enter Team Passcode" />
                        <button class="btn" id="unlockTeamBtn">Unlock Team Controls</button>`
                     : ""
                 }`
               : `<div class="pill-row">
                    <button class="pill-btn ${state.teamPortalTab === "JOBS" ? "active" : ""}" id="teamTabJobs">Jobs (${state.freelanceJobs.length})</button>
                    <button class="pill-btn ${state.teamPortalTab === "APPS" ? "active" : ""}" id="teamTabApps">Resumes (${state.freelanceApps.length})</button>
                  </div>
                  <div style="max-height:55vh;overflow-y:auto">
                    ${
                      state.teamPortalTab === "JOBS"
                        ? state.freelanceJobs
                            .map(
                              (j) => `
                          <div class="freelance-card">
                            <div style="display:flex;justify-content:space-between;gap:8px">
                              <strong>${esc(j.title)}</strong>
                              <span style="font-size:11px;font-weight:700">${esc(j.status)}</span>
                            </div>
                            <div class="muted" style="font-size:11px">Provider: ${esc(j.providerName)} (${esc(j.providerPhone)})</div>
                            <p style="font-size:13px;margin:6px 0">${esc(j.description)}</p>
                            <div style="display:flex;gap:6px;flex-wrap:wrap">
                              ${j.status !== "APPROVED" ? `<button class="btn team-approve-job" data-id="${esc(j.jobId)}" style="flex:1;margin:0;padding:8px">Approve</button>` : ""}
                              <button class="btn-outline team-edit-job" data-id="${esc(j.jobId)}" style="flex:1;margin:0;padding:8px">Edit</button>
                              ${j.status !== "REJECTED" ? `<button class="btn-outline btn-danger team-reject-job" data-id="${esc(j.jobId)}" style="width:auto;margin:0;padding:8px">Reject</button>` : ""}
                            </div>
                          </div>`
                            )
                            .join("")
                        : state.freelanceApps
                            .map((a) => {
                              const job = state.freelanceJobs.find((j) => j.jobId === a.jobId);
                              return `
                          <div class="freelance-card">
                            <div style="display:flex;justify-content:space-between;gap:8px">
                              <strong>${esc(a.applicantName)} (${esc(a.applicantPhone)})</strong>
                              <span style="font-size:11px;font-weight:700">${esc(a.status)}</span>
                            </div>
                            <div style="font-size:12px">Job: ${esc(a.jobTitle)}</div>
                            <div class="muted" style="font-size:12px">Skills: ${esc(a.skills)} • Pay: ${esc(a.expectedPay)}</div>
                            ${a.coverNote ? `<p style="font-size:12px;margin:4px 0">${esc(a.coverNote)}</p>` : ""}
                            ${a.resumeFileName ? `<div style="font-size:11px;color:#16a34a">Resume: ${esc(a.resumeFileName)}</div>` : ""}
                            ${job ? `<div class="muted" style="font-size:11px">Provider: ${esc(job.providerName)} (${esc(job.providerPhone)})</div>` : ""}
                            <div style="display:flex;gap:6px;margin-top:8px">
                              ${a.status === "PENDING_REVIEW" ? `<button class="btn-outline team-verify-app" data-id="${esc(a.appId)}" style="flex:1;margin:0;padding:8px">Verify</button>` : ""}
                              <button class="btn team-share-app" data-id="${esc(a.appId)}" style="flex:1;margin:0;padding:8px">Share to Provider</button>
                            </div>
                          </div>`;
                            })
                            .join("")
                    }
                  </div>`
           }
           <button class="btn-outline" id="closeTeamPortalBtn" style="margin-top:10px">Close</button>
         </div>
       </div>`
    : "";

  return submitModal + applyModal + teamModal;
}

let stagedResume = { name: "", base64: "", mime: "" };

function wireFreelanceHandlers() {
  document.getElementById("backFromPublicFreelanceBtn")?.addEventListener("click", () => {
    state.freelancePublicPage = false;
    render();
  });
  document.getElementById("openSubmitWorkBtn")?.addEventListener("click", () => {
    state.editJob = null;
    state.submitJobOpen = true;
    render();
  });
  document.getElementById("openTeamPortalBtn")?.addEventListener("click", () => {
    state.teamPortalOpen = true;
    render();
  });
  document.querySelectorAll(".apply-job-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      stagedResume = { name: "", base64: "", mime: "" };
      state.applyJob = state.freelanceJobs.find((j) => j.jobId === btn.dataset.jobId) || null;
      render();
    })
  );
  document.getElementById("closeJobModalBtn")?.addEventListener("click", () => {
    state.submitJobOpen = false;
    state.editJob = null;
    render();
  });
  document.getElementById("saveJobModalBtn")?.addEventListener("click", async () => {
    const title = document.getElementById("jobTitleIn")?.value.trim() || "";
    const budget = document.getElementById("jobBudgetIn")?.value.trim() || "";
    const location = document.getElementById("jobLocIn")?.value.trim() || "Remote / Worldwide";
    const skills = document.getElementById("jobSkillsIn")?.value.trim() || "";
    const description = document.getElementById("jobDescIn")?.value.trim() || "";
    if (!title || !description) return alert("Work title and description are required.");
    const now = Date.now();
    if (state.editJob) {
      await updateDoc(doc(db, "freelance_jobs", state.editJob.jobId), {
        title,
        description,
        skills,
        budget,
        location,
        status: state.editJob.status,
        approvedBy: state.profile?.userId || "team",
        updatedAt: now,
      });
      state.editJob = null;
      state.submitJobOpen = false;
      render();
      return;
    }
    const provName = state.profile?.displayName || document.getElementById("jobProvNameIn")?.value.trim() || "Work Provider";
    const provPhone = state.profile?.phone || document.getElementById("jobProvPhoneIn")?.value.trim() || "";
    const auto = isTeamMember() && document.getElementById("jobAutoApproveIn")?.checked;
    const jobId = "job_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    await setDoc(doc(db, "freelance_jobs", jobId), {
      jobId,
      title,
      description,
      skills,
      budget,
      location,
      providerUserId: state.profile?.userId || "guest_provider",
      providerName: provName,
      providerPhone: provPhone,
      status: auto ? "APPROVED" : "PENDING",
      approvedBy: auto ? state.profile?.userId || "team" : "",
      createdAt: now,
      updatedAt: now,
    });
    state.submitJobOpen = false;
    render();
    alert(auto ? "Job published worldwide!" : "Submitted! Waiting for Team approval.");
  });
  document.getElementById("appResumeIn")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 325000) {
      alert("Resume file must be under 320 KB.");
      e.target.value = "";
      return;
    }
    const r = new FileReader();
    r.onload = () => {
      const b64 = String(r.result || "").split(",")[1] || "";
      stagedResume = { name: file.name, base64: b64, mime: file.type || "application/octet-stream" };
      const lbl = document.getElementById("appResumeLabel");
      if (lbl) lbl.textContent = `Attached: ${file.name}`;
    };
    r.readAsDataURL(file);
  });
  document.getElementById("closeAppModalBtn")?.addEventListener("click", () => {
    state.applyJob = null;
    render();
  });
  document.getElementById("submitAppBtn")?.addEventListener("click", async () => {
    const job = state.applyJob;
    if (!job) return;
    const applicantName = document.getElementById("appNameIn")?.value.trim() || "";
    const applicantPhone = document.getElementById("appPhoneIn")?.value.trim() || "";
    const skills = document.getElementById("appSkillsIn")?.value.trim() || "";
    const expectedPay = document.getElementById("appPayIn")?.value.trim() || "";
    const coverNote = document.getElementById("appNoteIn")?.value.trim() || "";
    if (!applicantName || !applicantPhone) return alert("Name and phone number are required.");
    const appId = "app_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    const now = Date.now();
    await setDoc(doc(db, "freelance_applications", appId), {
      appId,
      jobId: job.jobId,
      jobTitle: job.title,
      applicantUserId: state.profile?.userId || "guest_seeker",
      applicantName,
      applicantPhone,
      skills,
      expectedPay,
      coverNote,
      resumeFileName: stagedResume.name,
      resumeBase64: stagedResume.base64,
      resumeMimeType: stagedResume.mime,
      status: "PENDING_REVIEW",
      reviewedBy: "",
      createdAt: now,
      updatedAt: now,
    });
    state.applyJob = null;
    render();
    alert("Application & resume sent to our Team for verification!");
  });
  document.getElementById("closeTeamPortalBtn")?.addEventListener("click", () => {
    state.teamPortalOpen = false;
    render();
  });
  document.getElementById("unlockTeamBtn")?.addEventListener("click", () => {
    const entered = document.getElementById("teamCodeIn")?.value.trim() || "";
    if (state.freelanceTeam?.teamCode && entered === state.freelanceTeam.teamCode) {
      state.unlockedTeamCode = entered;
      render();
    } else {
      alert("Invalid Team Passcode.");
    }
  });
  document.getElementById("teamTabJobs")?.addEventListener("click", () => {
    state.teamPortalTab = "JOBS";
    render();
  });
  document.getElementById("teamTabApps")?.addEventListener("click", () => {
    state.teamPortalTab = "APPS";
    render();
  });
  document.querySelectorAll(".team-approve-job").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await updateDoc(doc(db, "freelance_jobs", btn.dataset.id), {
        status: "APPROVED",
        approvedBy: state.profile?.userId || "team",
        updatedAt: Date.now(),
      });
    })
  );
  document.querySelectorAll(".team-reject-job").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await updateDoc(doc(db, "freelance_jobs", btn.dataset.id), {
        status: "REJECTED",
        approvedBy: state.profile?.userId || "team",
        updatedAt: Date.now(),
      });
    })
  );
  document.querySelectorAll(".team-edit-job").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.editJob = state.freelanceJobs.find((j) => j.jobId === btn.dataset.id) || null;
      state.submitJobOpen = true;
      render();
    })
  );
  document.querySelectorAll(".team-verify-app").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await updateDoc(doc(db, "freelance_applications", btn.dataset.id), {
        status: "VERIFIED",
        reviewedBy: state.profile?.userId || "team",
        updatedAt: Date.now(),
      });
    })
  );
  document.querySelectorAll(".team-share-app").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const a = state.freelanceApps.find((x) => x.appId === btn.dataset.id);
      if (!a) return;
      const job = state.freelanceJobs.find((j) => j.jobId === a.jobId);
      const summary = [
        "World Chat Freelancing — Verified Candidate",
        `Job: ${a.jobTitle}`,
        job ? `Work Provider: ${job.providerName} (${job.providerPhone})` : "",
        `Candidate: ${a.applicantName}`,
        `Phone: ${a.applicantPhone}`,
        a.skills ? `Skills: ${a.skills}` : "",
        a.expectedPay ? `Expected Pay: ${a.expectedPay}` : "",
        a.coverNote ? `Notes: ${a.coverNote}` : "",
      ].filter(Boolean).join("\n");
      if (a.resumeBase64) {
        const bytes = base64ToBytes(a.resumeBase64);
        const blob = new Blob([bytes], { type: a.resumeMimeType || "application/octet-stream" });
        const file = new File([blob], a.resumeFileName || "resume.pdf", { type: blob.type });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ title: a.jobTitle, text: summary, files: [file] }).catch(() => {});
        } else {
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = a.resumeFileName || "resume.pdf";
          link.click();
          navigator.clipboard?.writeText(summary).catch(() => {});
          alert("Resume downloaded & candidate summary copied! Send to the work provider.");
        }
      } else if (navigator.share) {
        await navigator.share({ title: a.jobTitle, text: summary }).catch(() => {});
      } else {
        navigator.clipboard?.writeText(summary).catch(() => {});
        alert("Verified candidate details copied to clipboard!");
      }
      await updateDoc(doc(db, "freelance_applications", a.appId), {
        status: "SHARED_WITH_PROVIDER",
        reviewedBy: state.profile?.userId || "team",
        updatedAt: Date.now(),
      });
    })
  );
}

document.addEventListener("contextmenu", (e) => {
  if (e.target.closest(".avatar") || e.target.tagName === "IMG") e.preventDefault();
});

let wasDesktop = window.innerWidth >= 820;
window.addEventListener("resize", () => {
  const nowDesktop = window.innerWidth >= 820;
  if (nowDesktop !== wasDesktop) {
    wasDesktop = nowDesktop;
    render();
  }
});

render();
if (state.profile) startCloudSync();
else if (state.freelancePublicPage) startFreelanceListeners();
else if (state.authTab === "link") startWebLinkSession();
