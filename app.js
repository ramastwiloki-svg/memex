import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { createClient } from "@supabase/supabase-js";

const app = document.getElementById("app");
const shield = `<svg viewBox="0 0 24 24" fill="none" stroke="#2cff6a" stroke-width="1.7"><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6l7-3z"/><path d="M12 8v4l3 2"/></svg>`;

const VAULT_STORAGE_KEY = "memex-encrypted-vault";
const LEGACY_PASSCODE_KEY = "memex-passcode";
const LEGACY_REMINDERS_KEY = "memex-reminders";
const KDF_ITERATIONS = 600_000;
const RECORDINGS_BUCKET = "memex-recordings";
const cloudSyncEnabled = import.meta.env.VITE_ENABLE_CLOUD_SYNC === "true";
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = cloudSyncEnabled && supabaseUrl && supabaseAnonKey
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { flowType: "pkce", autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
    })
  : null;
let vaultKey;
let decryptedReminders = [];
let cloudUser = null;
let clockTimer;

function getLegacyPasscode() { return localStorage.getItem(LEGACY_PASSCODE_KEY); }
function hasVault() { return Boolean(localStorage.getItem(VAULT_STORAGE_KEY) || getLegacyPasscode()); }
function getReminders() { return decryptedReminders; }

function bytesToBase64(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function deriveVaultKey(passcode, salt) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: KDF_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptPayload(value, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(value))
  );
  return { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) };
}

async function decryptPayload(record, key) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(record.iv) },
    key,
    base64ToBytes(record.ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

function readLegacyReminders() {
  const serialized = localStorage.getItem(LEGACY_REMINDERS_KEY);
  if (!serialized) return [];
  const reminders = JSON.parse(serialized);
  if (!Array.isArray(reminders)) throw new Error("Legacy reminder data is invalid.");
  return reminders;
}

async function createEncryptedVault(passcode, reminders) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveVaultKey(passcode, salt);
  await encryptLegacyRecordings(key);
  const payload = await encryptPayload(reminders, key);
  const vault = {
    version: 1,
    kdf: "PBKDF2-SHA-256",
    iterations: KDF_ITERATIONS,
    salt: bytesToBase64(salt),
    ...payload
  };
  localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(vault));
  await clearLegacyData();
  vaultKey = key;
  decryptedReminders = reminders;
}

async function unlockVault(passcode) {
  const serializedVault = localStorage.getItem(VAULT_STORAGE_KEY);
  if (!serializedVault) {
    if (passcode !== getLegacyPasscode()) throw new Error("Passcode does not match.");
    await createEncryptedVault(passcode, readLegacyReminders());
    return;
  }

  const vault = JSON.parse(serializedVault);
  if (vault.version !== 1 || vault.kdf !== "PBKDF2-SHA-256" || vault.iterations !== KDF_ITERATIONS) {
    throw new Error("Unsupported encrypted vault format.");
  }
  const salt = base64ToBytes(vault.salt);
  if (salt.length !== 16) throw new Error("Invalid encrypted vault salt.");
  const key = await deriveVaultKey(passcode, salt);
  const reminders = await decryptPayload(vault, key);
  if (!Array.isArray(reminders)) throw new Error("Invalid encrypted reminder data.");
  await clearLegacyData();
  vaultKey = key;
  decryptedReminders = reminders;
}

async function saveReminders(items) {
  if (!vaultKey) throw new Error("Vault is locked.");
  const vault = JSON.parse(localStorage.getItem(VAULT_STORAGE_KEY));
  Object.assign(vault, await encryptPayload(items, vaultKey));
  localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(vault));
  decryptedReminders = items;
}

function showToast(message) {
  let toast = document.getElementById("appToast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "appToast";
    toast.className = "app-toast";
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toast.hideTimer);
  toast.hideTimer = setTimeout(() => toast.classList.remove("visible"), 4500);
}

function updateSyncButton() {
  const button = document.getElementById("syncButton");
  const status = document.getElementById("syncStatus");
  if (button) button.textContent = cloudUser ? "SYNC ACCOUNT" : "SIGN IN TO SYNC";
  if (status) status.textContent = cloudUser ? `CONNECTED // ${cloudUser.email || "ACCOUNT"}` : "NOT CONNECTED";
}

function initializeCloudAuth() {
  if (!supabase) return;
  supabase.auth.onAuthStateChange((_event, session) => {
    cloudUser = session?.user ?? null;
    updateSyncButton();
  });
  void supabase.auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    cloudUser = data.session?.user ?? null;
    updateSyncButton();
  }).catch(error => showToast(`Sync sign-in status unavailable: ${error.message}`));

  if (Capacitor.isNativePlatform()) {
    void App.addListener("appUrlOpen", async ({ url }) => {
      try {
        const callbackUrl = new URL(url);
        const code = callbackUrl.searchParams.get("code");
        if (callbackUrl.protocol !== "com.memex.memoryvault:" || callbackUrl.hostname !== "login-callback" || !code) return;
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) throw error;
        showToast("Signed in. Open Sync Account to sync your encrypted vault.");
      } catch (error) {
        showToast(`Magic-link sign-in failed: ${error.message}`);
      }
    }).catch(error => showToast(`Unable to register sign-in callback: ${error.message}`));
  }
}

function openAudioDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("memex-recordings", 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("recordings")) database.createObjectStore("recordings");
      if (!database.objectStoreNames.contains("encrypted-recordings")) database.createObjectStore("encrypted-recordings");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function encryptRecording(blob, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    await blob.arrayBuffer()
  );
  return { version: 1, iv, ciphertext, type: blob.type };
}

function putEncryptedRecording(database, id, record) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("encrypted-recordings", "readwrite");
    transaction.objectStore("encrypted-recordings").put(record, id);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("Recording transaction aborted."));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function encryptLegacyRecordings(key) {
  const db = await openAudioDatabase();
  try {
    const store = db.transaction("recordings", "readonly").objectStore("recordings");
    const [keys, recordings] = await Promise.all([
      requestResult(store.getAllKeys()),
      requestResult(store.getAll())
    ]);
    for (let index = 0; index < keys.length; index += 1) {
      if (!(recordings[index] instanceof Blob)) continue;
      await putEncryptedRecording(db, keys[index], await encryptRecording(recordings[index], key));
    }
  } finally {
    db.close();
  }
}

async function clearLegacyData() {
  const db = await openAudioDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("recordings", "readwrite");
      transaction.objectStore("recordings").clear();
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error("Legacy recording cleanup aborted."));
    });
  } finally {
    db.close();
  }
  localStorage.removeItem(LEGACY_PASSCODE_KEY);
  localStorage.removeItem(LEGACY_REMINDERS_KEY);
}

async function clearAllLocalAccountData() {
  try {
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) {
      await LocalNotifications.cancel(pending);
    }
  } catch {
    // Notification cleanup is best-effort if the native plugin is unavailable.
  }

  const db = await openAudioDatabase();
  try {
    await Promise.all(["recordings", "encrypted-recordings"].map(storeName => new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, "readwrite");
      transaction.objectStore(storeName).clear();
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error("Local account data cleanup aborted."));
    })));
  } finally {
    db.close();
  }

  localStorage.removeItem(VAULT_STORAGE_KEY);
  localStorage.removeItem(LEGACY_PASSCODE_KEY);
  localStorage.removeItem(LEGACY_REMINDERS_KEY);
  vaultKey = undefined;
  decryptedReminders = [];
}

async function deleteCloudAccount() {
  if (!supabase) throw new Error("Cloud sync is not configured.");
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!sessionData.session) throw new Error("You must be signed in to delete the account.");

  const { error } = await supabase.functions.invoke("delete-account");
  if (error) throw new Error(`Account deletion failed: ${error.message}`);
  await clearAllLocalAccountData();
  await supabase.auth.signOut();
  cloudUser = null;
  updateSyncButton();
  return "Account and associated cloud data deleted.";
}

async function saveRecording(id, blob) {
  if (!vaultKey) throw new Error("Vault is locked.");
  const record = await encryptRecording(blob, vaultKey);
  const db = await openAudioDatabase();
  try {
    await putEncryptedRecording(db, id, record);
  } finally {
    db.close();
  }
}

async function readRecording(id) {
  if (!vaultKey) throw new Error("Vault is locked.");
  const db = await openAudioDatabase();
  let record;
  try {
    record = await requestResult(db.transaction("encrypted-recordings", "readonly").objectStore("encrypted-recordings").get(id));
  } finally {
    db.close();
  }
  if (!record || record.version !== 1) return undefined;
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: record.iv },
    vaultKey,
    record.ciphertext
  );
  return new Blob([plaintext], { type: record.type || "application/octet-stream" });
}

function mergeReminderData(local, remote) {
  const merged = new Map();
  for (const reminder of [...remote, ...local]) {
    if (!reminder || typeof reminder.id !== "string") throw new Error("A synced reminder has invalid data.");
    const previous = merged.get(reminder.id);
    const time = Date.parse(reminder.updatedAt || reminder.when) || 0;
    const previousTime = previous ? Date.parse(previous.updatedAt || previous.when) || 0 : -1;
    if (!previous || time >= previousTime) merged.set(reminder.id, reminder);
  }
  return [...merged.values()].sort((a, b) =>
    (Date.parse(b.updatedAt || b.when) || 0) - (Date.parse(a.updatedAt || a.when) || 0)
  );
}

function isUuid(value) {
  return /^[\da-f]{8}-([\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

function cloudRecordingPath(userId, audioId) {
  if (!isUuid(audioId)) throw new Error("A voice note has an invalid sync identifier.");
  return `${userId}/${audioId}.json`;
}

async function listCloudRecordings(userId) {
  const bucket = supabase.storage.from(RECORDINGS_BUCKET);
  const ids = new Set();
  let offset = 0;
  while (true) {
    const { data, error } = await bucket.list(userId, {
      limit: 1000,
      offset,
      sortBy: { column: "name", order: "asc" }
    });
    if (error) throw new Error(`Could not list synced voice notes: ${error.message}`);
    for (const entry of data) {
      if (entry.name.endsWith(".json")) ids.add(entry.name.slice(0, -5));
    }
    if (data.length < 1000) return ids;
    offset += data.length;
  }
}

async function syncVoiceNotes(userId, reminders, accountKey) {
  const ids = [...new Set(reminders.map(reminder => reminder.audioId).filter(Boolean))];
  if (ids.length === 0) return;
  const bucket = supabase.storage.from(RECORDINGS_BUCKET);
  const cloudIds = await listCloudRecordings(userId);

  for (const id of ids) {
    const path = cloudRecordingPath(userId, id);
    const localAudio = await readRecording(id);
    if (localAudio) {
      if (cloudIds.has(id)) continue;
      const encrypted = await encryptRecording(localAudio, accountKey);
      const serialized = JSON.stringify({
        version: encrypted.version,
        iv: bytesToBase64(encrypted.iv),
        ciphertext: bytesToBase64(new Uint8Array(encrypted.ciphertext)),
        type: encrypted.type
      });
      const { error } = await bucket.upload(path, new Blob([serialized], { type: "application/json" }), {
        contentType: "application/json",
        upsert: false
      });
      if (error) throw new Error(`Could not upload an encrypted voice note: ${error.message}`);
      cloudIds.add(id);
      continue;
    }

    if (!cloudIds.has(id)) throw new Error("A voice note is missing from this device and the cloud.");
    const { data, error } = await bucket.download(path);
    if (error) throw new Error(`Could not download an encrypted voice note: ${error.message}`);
    const encrypted = JSON.parse(await data.text());
    if (encrypted.version !== 1) throw new Error("A synced voice note uses an unsupported format.");
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(encrypted.iv) },
      accountKey,
      base64ToBytes(encrypted.ciphertext)
    );
    await saveRecording(id, new Blob([plaintext], { type: encrypted.type || "application/octet-stream" }));
  }
}

function makeCloudVaultRow(userId, vault, payload) {
  return {
    user_id: userId,
    revision: 1,
    version: vault.version,
    kdf: vault.kdf,
    iterations: vault.iterations,
    salt: vault.salt,
    iv: payload.iv,
    ciphertext: payload.ciphertext,
    updated_at: new Date().toISOString()
  };
}

async function syncEncryptedVault(syncPasscode, user) {
  if (!supabase || !vaultKey) throw new Error("Unlock the local vault and configure Supabase before syncing.");
  const localVault = JSON.parse(localStorage.getItem(VAULT_STORAGE_KEY));

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: remoteVault, error: readError } = await supabase
      .from("memex_vaults")
      .select("user_id,revision,version,kdf,iterations,salt,iv,ciphertext,updated_at")
      .eq("user_id", user.id)
      .maybeSingle();
    if (readError) throw new Error(`Could not read the cloud vault: ${readError.message}`);

    if (!remoteVault) {
      let accountKey;
      try {
        accountKey = await deriveVaultKey(syncPasscode, base64ToBytes(localVault.salt));
        await decryptPayload(localVault, accountKey);
      } catch {
        throw new Error("For the first sync, enter the passcode that unlocks this device.");
      }
      await syncVoiceNotes(user.id, getReminders(), accountKey);
      const { error } = await supabase.from("memex_vaults").insert(makeCloudVaultRow(user.id, localVault, localVault));
      if (error?.code === "23505") continue;
      if (error) throw new Error(`Could not create the cloud vault: ${error.message}`);
      return;
    }

    if (remoteVault.version !== 1 || remoteVault.kdf !== "PBKDF2-SHA-256" || remoteVault.iterations !== KDF_ITERATIONS) {
      throw new Error("The cloud vault uses an unsupported encryption format.");
    }
    const accountKey = await deriveVaultKey(syncPasscode, base64ToBytes(remoteVault.salt));
    let remoteReminders;
    try {
      remoteReminders = await decryptPayload(remoteVault, accountKey);
    } catch {
      throw new Error("The cloud sync passcode is incorrect or the encrypted cloud vault is damaged.");
    }
    if (!Array.isArray(remoteReminders)) throw new Error("The cloud vault contains invalid reminder data.");
    const merged = mergeReminderData(getReminders(), remoteReminders);
    await syncVoiceNotes(user.id, merged, accountKey);
    const payload = await encryptPayload(merged, accountKey);
    const { data: updated, error: updateError } = await supabase
      .from("memex_vaults")
      .update({ ...payload, revision: remoteVault.revision + 1, updated_at: new Date().toISOString() })
      .eq("user_id", user.id)
      .eq("revision", remoteVault.revision)
      .select("user_id")
      .maybeSingle();
    if (updateError) throw new Error(`Could not update the cloud vault: ${updateError.message}`);
    if (!updated) continue;
    await saveReminders(merged);
    return;
  }
  throw new Error("The cloud vault changed during sync. Please try syncing again.");
}

async function scheduleReminderNotification(reminder) {
  if (!Capacitor.isNativePlatform()) return;
  const permission = await LocalNotifications.checkPermissions();
  const result = permission.display === "granted" ? permission : await LocalNotifications.requestPermissions();
  if (result.display !== "granted") throw new Error("Notification permission was not granted.");
  await LocalNotifications.schedule({
    notifications: [{
      id: reminder.notificationId,
      title: "Memex reminder",
      body: "Open Memex to view your encrypted reminder.",
      schedule: { at: new Date(reminder.when) },
      extra: { reminderId: reminder.id }
    }]
  });
}

async function cancelReminderNotification(reminder) {
  if (Capacitor.isNativePlatform() && reminder.notificationId) {
    await LocalNotifications.cancel({ notifications: [{ id: reminder.notificationId }] });
  }
}

function renderLock(isUnlock = false) {
  let stage = isUnlock ? "unlock" : "create";
  let code = "";
  let first = "";
  let busy = false;
  let migratingReminders;

  const title = () => stage === "unlock" ? "UNLOCK MEMEX" : stage === "create" ? "CREATE ENCRYPTION PASSCODE" : "CONFIRM PASSCODE";
  const subtitle = () => stage === "unlock"
    ? "Enter your passcode to decrypt your local vault"
    : stage === "create"
      ? migratingReminders
        ? "Choose a new 8+ digit passcode to encrypt existing data"
        : "Choose an 8+ digit passcode. It cannot be recovered."
      : "Re-enter the same passcode to confirm";

  app.innerHTML = `
    <main class="locked-screen">
      <section class="lock-card">
        <div class="shield-ring">${shield}</div>
        <h1 class="lock-title">${title()}</h1>
        <p class="lock-subtitle">${subtitle()}</p>
        <div class="dots"></div>
        <div class="keypad">
          ${[1,2,3,4,5,6,7,8,9].map(n => `<button class="key" data-key="${n}">${n}</button>`).join("")}
          <button class="key" data-key="0">0</button>
          <button class="key back" id="back">◁</button>
        </div>
      </section>
    </main>`;

  function update() {
    document.querySelector(".dots").innerHTML = Array.from({length: Math.max(code.length, 4)}, (_,i) =>
      `<span class="dot ${i < code.length ? "filled" : ""}"></span>`).join("");
    let keypad = document.querySelector(".keypad");
    let confirm = document.getElementById("confirm");
    const minimumLength = stage === "unlock" && !localStorage.getItem(VAULT_STORAGE_KEY) ? 4 : 8;
    if (code.length >= minimumLength) {
      if (!confirm) keypad.insertAdjacentHTML("beforeend", `<button class="key confirm-key" id="confirm">${stage === "unlock" ? "UNLOCK" : "CONFIRM"}</button>`);
    } else if (confirm) confirm.remove();
  }

  document.querySelectorAll("[data-key]").forEach(btn => btn.addEventListener("click", () => {
    if (!busy && code.length < 12) code += btn.dataset.key;
    update();
  }));
  document.getElementById("back").addEventListener("click", () => {
    if (!busy) code = code.slice(0,-1);
    update();
  });
  document.querySelector(".keypad").addEventListener("click", async e => {
    if (e.target.id !== "confirm" || busy) return;
    if (stage === "create") {
      first = code; code = ""; stage = "confirm";
      document.querySelector(".lock-title").textContent = title();
      document.querySelector(".lock-subtitle").textContent = subtitle();
      update();
      document.querySelectorAll("#confirm").forEach(el => el.remove());
      update();
    } else if (stage === "confirm") {
      if (code !== first) {
        first = "";
        code = "";
        stage = "create";
        document.querySelector(".lock-title").textContent = title();
        document.querySelector(".lock-subtitle").textContent = subtitle();
        update();
        showToast("Passcodes did not match. Start again.");
        return;
      }
      busy = true;
      try {
        const reminders = migratingReminders ?? readLegacyReminders();
        await createEncryptedVault(first, reminders);
        renderDashboard();
      } catch {
        busy = false;
        showToast("Could not encrypt your data. It has not been removed; try again.");
      }
    } else if (stage === "unlock") {
      busy = true;
      try {
        if (!localStorage.getItem(VAULT_STORAGE_KEY)) {
          if (code !== getLegacyPasscode()) throw new Error("Incorrect passcode.");
          migratingReminders = readLegacyReminders();
          code = "";
          stage = "create";
          busy = false;
          document.querySelector(".lock-title").textContent = title();
          document.querySelector(".lock-subtitle").textContent = subtitle();
          update();
          showToast("Your old data is unencrypted. Set a new passcode to encrypt it.");
          return;
        }
        await unlockVault(code);
        renderDashboard();
      } catch {
        busy = false;
        code = "";
        update();
        showToast("Passcode is incorrect or the encrypted vault could not be opened.");
      }
    }
  });
  update();
}

function pad(n) { return String(n).padStart(2, "0"); }

function renderDashboard() {
  app.innerHTML = `
    <main class="dashboard">
      <header class="topbar">
        <div class="topbar-left"><span>⌁ MEMEX_v2.0</span><span>◆ LOCAL VAULT</span></div>
        <div class="topbar-right"><span>REMINDERS: <b id="reminderCount">0</b></span><span>UPTIME: <b id="uptime">00:00:00</b></span><span class="online-dot">◉ LOCAL</span></div>
      </header>
      <section class="hero">
        <div class="analog-clock">
          <span class="clock-number n12">12</span><span class="clock-number n3">3</span><span class="clock-number n6">6</span><span class="clock-number n9">9</span>
          <span class="clock-brand">MEMEX</span>
          <div class="hand hour" id="hourHand"></div><div class="hand minute" id="minuteHand"></div><div class="hand second" id="secondHand"></div><div class="clock-pin"></div>
        </div>
        <div class="digital-time" id="digitalTime"></div>
        <div class="date-line" id="dateLine"></div>
      </section>
      <section class="memory-bank">
        <h2 class="memory-title">// MEMORY_BANK</h2>
        ${cloudSyncEnabled ? `<div class="sync-row"><span id="syncStatus">NOT CONNECTED</span><button class="sync-btn" id="syncButton">SIGN IN TO SYNC</button></div>` : ""}
        <button class="new-btn" id="newReminder"><span>+</span> NEW REMINDER</button>
        <div class="tabs">
          <button class="tab active" data-tab="active">△ ACTIVE <span class="tab-count" id="activeCount">0</span></button>
          <button class="tab" data-tab="completed">⌁ COMPLETED <span class="tab-count" id="completedCount">0</span></button>
        </div>
        <div class="reminder-list" id="reminderList"></div>
      </section>
      <footer class="footer">MEMEX // PERSONAL MEMORY SYSTEM // 2026</footer>
    </main>`;

  let tab = "active";
  const started = Date.now();
  clearInterval(clockTimer);

  function tick() {
    const now = new Date();
    document.getElementById("digitalTime").innerHTML = `${pad(now.getHours())}<span class="colon">:</span>${pad(now.getMinutes())}<span class="colon">:</span>${pad(now.getSeconds())}`;
    document.getElementById("dateLine").textContent = `${now.toLocaleDateString("en-US",{weekday:"long"}).toUpperCase()} // ${now.toLocaleDateString("en-US",{month:"short",day:"2-digit",year:"numeric"}).toUpperCase()}`;
    document.getElementById("hourHand").style.transform = `rotate(${(now.getHours()%12)*30 + now.getMinutes()*0.5}deg)`;
    document.getElementById("minuteHand").style.transform = `rotate(${now.getMinutes()*6 + now.getSeconds()*0.1}deg)`;
    document.getElementById("secondHand").style.transform = `rotate(${now.getSeconds()*6}deg)`;
    const seconds = Math.floor((Date.now()-started)/1000);
    document.getElementById("uptime").textContent = `${pad(Math.floor(seconds/3600))}:${pad(Math.floor(seconds%3600/60))}:${pad(seconds%60)}`;
  }
  tick(); clockTimer = setInterval(tick, 1000);

  function renderReminders() {
    const items = getReminders();
    const active = items.filter(r => !r.completed);
    const completed = items.filter(r => r.completed);
    document.getElementById("activeCount").textContent = active.length;
    document.getElementById("completedCount").textContent = completed.length;
    document.getElementById("reminderCount").textContent = active.length;
    const visible = tab === "active" ? active : completed;
    const list = document.getElementById("reminderList");
    list.querySelectorAll("audio").forEach(audio => {
      if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
    });
    list.innerHTML = visible.length ? visible.map(r => `
      <div class="reminder-card"><div><strong>${escapeHtml(r.title)}</strong><small>${escapeHtml(new Date(r.when).toLocaleString())} ${r.notes ? " // "+escapeHtml(r.notes) : ""}</small>
      ${r.audioId ? `<audio class="recording-player" controls preload="none" data-recording="${escapeHtml(r.audioId)}"></audio>` : ""}</div>
      ${tab === "active" ? `<button class="complete-btn" data-id="${r.id}">COMPLETE</button>` : ""}</div>`).join("") :
      `<div class="empty">${tab === "active" ? "NO ACTIVE REMINDERS // SET ONE ABOVE" : "NO COMPLETED REMINDERS"}</div>`;
    list.querySelectorAll("audio[data-recording]").forEach(async audio => {
      try {
        const recording = await readRecording(audio.dataset.recording);
        if (recording && audio.isConnected) audio.src = URL.createObjectURL(recording);
      } catch {
        showToast("Unable to load the saved voice recording.");
      }
    });
    list.querySelectorAll("[data-id]").forEach(btn => btn.addEventListener("click", async () => {
      const items = getReminders().map(r => r.id === btn.dataset.id
        ? { ...r, completed:true, updatedAt:new Date().toISOString() }
        : r);
      const reminder = items.find(r => r.id === btn.dataset.id);
      try {
        await saveReminders(items);
      } catch {
        showToast("Unable to encrypt and save this change.");
        return;
      }
      renderReminders();
      try {
        await cancelReminderNotification(reminder);
      } catch {
        showToast("Reminder completed, but its scheduled notification could not be cancelled.");
      }
    }));
  }
  renderReminders();

  document.querySelectorAll(".tab").forEach(btn => btn.addEventListener("click", () => {
    tab = btn.dataset.tab;
    document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b === btn));
    renderReminders();
  }));
  document.getElementById("newReminder").addEventListener("click", openModal);
  if (cloudSyncEnabled) {
    document.getElementById("syncButton").addEventListener("click", openSyncModal);
  }
  updateSyncButton();
}

function escapeHtml(value) {
  const div = document.createElement("div"); div.textContent = value; return div.innerHTML;
}

function openSyncModal() {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <section class="modal">
      <div class="modal-head"><span>// ENCRYPTED SYNC</span><button class="close" id="closeSyncModal">×</button></div>
      <div id="syncModalContent"><p class="sync-copy">Checking sync setup...</p></div>
    </section>`;
  document.querySelector(".dashboard").appendChild(backdrop);
  const closeModal = () => backdrop.remove();
  document.getElementById("closeSyncModal").onclick = closeModal;
  backdrop.addEventListener("click", event => {
    if (event.target === backdrop) closeModal();
  });

  const content = document.getElementById("syncModalContent");
  if (!supabase) {
    content.innerHTML = `
      <p class="sync-copy">Cloud sync is not configured yet. Add your Supabase project URL and public anon key to a local <code>.env</code> file, create the database and storage policies, then rebuild the app.</p>
      <p class="sync-copy">See <strong>SYNC_SETUP.md</strong> for setup instructions. Do not put a service-role key in the app.</p>`;
    return;
  }

  void supabase.auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    cloudUser = data.session?.user ?? null;
    updateSyncButton();
    if (cloudUser) renderSignedIn();
    else renderSignedOut();
  }).catch(error => {
    content.textContent = `Unable to check account status: ${error.message}`;
  });

  function renderSignedOut() {
    content.innerHTML = `
      <p class="sync-copy">Sign in with an email magic link. Your passcode and vault contents are never sent to Supabase.</p>
      <form id="magicLinkForm">
        <div class="field"><label for="syncEmail">EMAIL</label><input id="syncEmail" type="email" autocomplete="email" required placeholder="you@example.com" /></div>
        <button class="set-btn" type="submit">SEND MAGIC LINK</button>
      </form>
      <p class="sync-status" id="syncMessage" role="status"></p>`;
    document.getElementById("magicLinkForm").addEventListener("submit", async event => {
      event.preventDefault();
      const email = document.getElementById("syncEmail").value.trim();
      const message = document.getElementById("syncMessage");
      const button = event.currentTarget.querySelector("button");
      button.disabled = true;
      message.textContent = "Sending sign-in link...";
      try {
        const redirectTo = Capacitor.isNativePlatform()
          ? "com.memex.memoryvault://login-callback"
          : window.location.origin;
        const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
        if (error) throw error;
        message.textContent = "Check your email and open the magic link on this device to finish signing in.";
      } catch (error) {
        message.textContent = `Could not send sign-in link: ${error.message}`;
      } finally {
        button.disabled = false;
      }
    });
  }

  function renderSignedIn() {
    content.innerHTML = `
      <p class="sync-copy">Signed in as <strong id="syncAccountEmail"></strong>.</p>
      <p class="sync-copy">Enter the cloud sync passcode from the first device. For the first sync, use this device's passcode. It is used only on-device and is not uploaded.</p>
      <form id="syncForm">
        <div class="field"><label for="syncPasscode">CLOUD SYNC PASSCODE</label><input id="syncPasscode" type="password" inputmode="numeric" pattern="[0-9]{8,12}" minlength="8" maxlength="12" autocomplete="off" required placeholder="8–12 digits" /></div>
        <button class="set-btn" id="syncNow" type="submit">SYNC ENCRYPTED VAULT</button>
      </form>
      <p class="sync-status" id="syncMessage" role="status"></p>
      <div class="sync-account-actions">
        <button class="sync-signout" id="syncSignOut" type="button">SIGN OUT</button>
        <button class="sync-delete" id="deleteAccount" type="button">DELETE ACCOUNT</button>
      </div>`;
    document.getElementById("syncAccountEmail").textContent = cloudUser.email || "account";
    document.getElementById("syncForm").addEventListener("submit", async event => {
      event.preventDefault();
      const passcode = document.getElementById("syncPasscode").value;
      const button = document.getElementById("syncNow");
      const message = document.getElementById("syncMessage");
      button.disabled = true;
      button.textContent = "SYNCING...";
      message.textContent = "Encrypting and syncing vault data...";
      try {
        await syncEncryptedVault(passcode, cloudUser);
        closeModal();
        renderDashboard();
        showToast("Encrypted vault sync completed.");
      } catch (error) {
        message.textContent = `Sync failed: ${error.message}`;
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = "SYNC ENCRYPTED VAULT";
        }
      }
    });
    document.getElementById("syncSignOut").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const { error } = await supabase.auth.signOut();
        if (error) throw error;
        cloudUser = null;
        updateSyncButton();
        renderSignedOut();
      } catch (error) {
        button.disabled = false;
        document.getElementById("syncMessage").textContent = `Sign-out failed: ${error.message}`;
      }
    });
    document.getElementById("deleteAccount").addEventListener("click", async event => {
      const confirmed = window.confirm(
        "Permanently delete this account, encrypted cloud reminders and recordings, and the local vault? This cannot be undone."
      );
      if (!confirmed) return;
      const button = event.currentTarget;
      const message = document.getElementById("syncMessage");
      button.disabled = true;
      button.textContent = "DELETING...";
      message.textContent = "Deleting account and associated data...";
      try {
        await deleteCloudAccount();
        closeModal();
        renderLock();
        showToast("Account and associated data deleted.");
      } catch (error) {
        message.textContent = `Deletion failed: ${error.message}`;
        button.disabled = false;
        button.textContent = "DELETE ACCOUNT";
      }
    });
  }
}

function openModal() {
  let recorder;
  let recordingParts = [];
  let recordedAudio;
  let microphoneStream;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <section class="modal">
      <div class="modal-head"><span>// CREATE REMINDER</span><button class="close" id="closeModal">×</button></div>
      <div class="field"><label>WHAT TO REMEMBER</label><input id="reminderTitle" placeholder="Enter reminder title..." /></div>
      <div class="field"><label>WHEN</label><input id="reminderWhen" type="datetime-local" /></div>
      <div class="field"><label>VOICE MESSAGE (OPTIONAL)</label><button class="voice-btn" id="voiceBtn">♧ &nbsp; RECORD VOICE MESSAGE</button></div>
      <div class="field"><label>PERSONAL NOTES (OPTIONAL)</label><textarea id="reminderNotes" placeholder="Add notes..."></textarea></div>
      <button class="set-btn" id="setReminder">SET REMINDER</button>
    </section>`;
  document.querySelector(".dashboard").appendChild(backdrop);
  const closeModal = () => {
    if (recorder?.state === "recording") recorder.stop();
    microphoneStream?.getTracks().forEach(track => track.stop());
    backdrop.remove();
  };
  document.getElementById("closeModal").onclick = closeModal;
  backdrop.addEventListener("click", event => {
    if (event.target === backdrop) closeModal();
  });
  document.getElementById("voiceBtn").onclick = async event => {
    const button = event.currentTarget;
    if (recorder?.state === "recording") {
      recorder.stop();
      button.textContent = "♧  RECORD VOICE MESSAGE";
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast("Voice recording is not supported on this device.");
      return;
    }
    try {
      microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingParts = [];
      recorder = new MediaRecorder(microphoneStream);
      recorder.addEventListener("dataavailable", data => {
        if (data.data.size) recordingParts.push(data.data);
      });
      recorder.addEventListener("stop", () => {
        recordedAudio = new Blob(recordingParts, { type: recorder.mimeType || recordingParts[0]?.type || "audio/webm" });
        microphoneStream?.getTracks().forEach(track => track.stop());
        microphoneStream = undefined;
        if (button.isConnected) button.textContent = "✓  VOICE MESSAGE READY";
      }, { once: true });
      recorder.start();
      button.textContent = "■  STOP RECORDING";
    } catch {
      microphoneStream?.getTracks().forEach(track => track.stop());
      microphoneStream = undefined;
      showToast("Microphone access was denied or unavailable.");
    }
  };
  document.getElementById("setReminder").onclick = async () => {
    const title = document.getElementById("reminderTitle").value.trim();
    const when = document.getElementById("reminderWhen").value;
    const reminderDate = new Date(when);
    if (!title || !when || Number.isNaN(reminderDate.getTime()) || reminderDate <= new Date()) {
      document.getElementById("reminderTitle").style.borderColor = !title ? "#ff4967" : "";
      document.getElementById("reminderWhen").style.borderColor =
        !when || Number.isNaN(reminderDate.getTime()) || reminderDate <= new Date() ? "#ff4967" : "";
      if (when && reminderDate <= new Date()) showToast("Choose a reminder time in the future.");
      return;
    }
    if (recorder?.state === "recording") {
      showToast("Stop your voice recording before saving this reminder.");
      return;
    }

    const saveButton = document.getElementById("setReminder");
    saveButton.disabled = true;
    saveButton.textContent = "SAVING...";
    try {
      const items = getReminders();
      const usedNotificationIds = new Set(items.map(item => item.notificationId));
      let notificationId;
      do {
        notificationId = crypto.getRandomValues(new Uint32Array(1))[0] % 2147483647 + 1;
      } while (usedNotificationIds.has(notificationId));
      const reminder = {
        id: crypto.randomUUID(),
        notificationId,
        title,
        when: reminderDate.toISOString(),
        notes: document.getElementById("reminderNotes").value.trim(),
        updatedAt: new Date().toISOString(),
        completed: false
      };
      if (recordedAudio) {
        reminder.audioId = crypto.randomUUID();
        await saveRecording(reminder.audioId, recordedAudio);
      }
      items.unshift(reminder);
      await saveReminders(items);
      closeModal();
      renderDashboard();
      try {
        await scheduleReminderNotification(reminder);
      } catch {
        showToast("Reminder saved, but its notification could not be scheduled. Check notification permissions.");
      }
    } catch {
      saveButton.disabled = false;
      saveButton.textContent = "SET REMINDER";
      showToast("Unable to save the reminder on this device.");
    }
  };
  const localDate = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
  document.getElementById("reminderWhen").min = localDate.toISOString().slice(0, 16);
}

initializeCloudAuth();
if (hasVault()) renderLock(true); else renderLock();
