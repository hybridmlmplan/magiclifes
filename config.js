// Magiclifes Unified Portal — Central Configuration, Private Testing Lock & Business Rules
// Firebase Project: magiclifes-f3ff2 (Cloud Firestore, asia-south1 Mumbai)
// Note: Built for lakhs of members using modular per-document reads + limit(25) pagination.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDocs,
  increment,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

export const firebaseConfig = {
  apiKey: "AIzaSyCC_W-INKpLJSLOHWDR9Oih0_GHaXy3tNQ",
  authDomain: "magiclifes-f3ff2.firebaseapp.com",
  projectId: "magiclifes-f3ff2",
  storageBucket: "magiclifes-f3ff2.firebasestorage.app",
  messagingSenderId: "463387879568",
  appId: "1:463387879568:web:3a3918c984fe54d7fcd015",
  measurementId: "G-XYCC2NJYJL"
};

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// ===== PRIVATE TESTING LOCK (false = Public Launch; Admin pages stay locked) =====
export const PRIVATE_TESTING_LOCK = false;
const ADMIN_LOCK_PAGES = ["admin.html", "members-admin.html", "closing.html"];

function mountPrivateLockOverlay() {
  if (typeof document === "undefined") return;
  const curPage = ((typeof location !== "undefined" ? location.pathname.split("/").pop() : "") || "index.html").toLowerCase();
  const isAdminPage = ADMIN_LOCK_PAGES.includes(curPage);
  if (!PRIVATE_TESTING_LOCK && !isAdminPage) return;

  const overlay = document.createElement("div");
  overlay["id"] = "mlPrivateLock";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:999999;background:linear-gradient(135deg,#0f172a,#0f4c81);" +
    "display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;";
  overlay.innerHTML =
    '<div style="background:#fff;color:#0f172a;width:100%;max-width:360px;border-radius:16px;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,.35);">' +
      '<h2 style="margin:0 0 4px;font-size:18px;color:#0f4c81;">Magiclifes — ' + (isAdminPage ? 'Admin Login' : 'Private Testing') + '</h2>' +
      '<p style="margin:0 0 14px;font-size:12px;color:#64748b;">' + (isAdminPage ? 'Authorized Admin login zaroori hai.' : 'Admin login zaroori hai (SIRF private testing mode active).') + '</p>' +
      '<label style="display:block;font-size:11px;font-weight:600;color:#64748b;margin:8px 0 3px;">Admin Email</label>' +
      '<input id="mlLockEmail" type="email" autocomplete="username" placeholder="Admin email" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:9px;font-size:14px;box-sizing:border-box;" />' +
      '<label style="display:block;font-size:11px;font-weight:600;color:#64748b;margin:10px 0 3px;">Password</label>' +
      '<input id="mlLockPass" type="password" autocomplete="current-password" placeholder="Password" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:9px;font-size:14px;box-sizing:border-box;" />' +
      '<button id="mlLockBtn" style="width:100%;margin-top:14px;padding:11px;border:none;border-radius:9px;background:#0f4c81;color:#fff;font-size:14px;font-weight:700;cursor:pointer;">Unlock Portal</button>' +
      '<div id="mlLockMsg" style="margin-top:10px;font-size:12px;color:#dc2626;min-height:16px;"></div>' +
    '</div>';

  const logoutPill = document.createElement("button");
  logoutPill["id"] = "mlLockLogout";
  logoutPill.textContent = "Lock / Logout";
  logoutPill.style.cssText =
    "position:fixed;right:12px;bottom:12px;z-index:99999;width:auto;margin:0;padding:7px 12px;" +
    "border:none;border-radius:999px;background:#0f172a;color:#fff;font-size:11px;font-weight:700;" +
    "box-shadow:0 4px 12px rgba(0,0,0,.25);cursor:pointer;display:none;";

  const attach = () => {
    if (!document.getElementById("mlPrivateLock")) document.body.appendChild(overlay);
    if (!document.getElementById("mlLockLogout")) document.body.appendChild(logoutPill);

    const btn = document.getElementById("mlLockBtn");
    const msg = document.getElementById("mlLockMsg");
    const doLogin = async () => {
      const email = document.getElementById("mlLockEmail").value.trim();
      const pass = document.getElementById("mlLockPass").value;
      if (!email || !pass) { msg.textContent = "Email aur password dalein."; return; }
      msg.style.color = "#0f4c81";
      msg.textContent = "Checking login...";
      btn.disabled = true;
      try {
        await signInWithEmailAndPassword(auth, email, pass);
        msg.textContent = "";
      } catch (err) {
        msg.style.color = "#dc2626";
        msg.textContent = "Login failed: " + (err["message"] || "Invalid credentials");
      } finally {
        btn.disabled = false;
      }
    };
    btn.addEventListener("click", doLogin);
    document.getElementById("mlLockPass").addEventListener("keydown", (ev) => {
      if (ev["key"] === "Enter") doLogin();
    });
    logoutPill.addEventListener("click", async () => {
      await signOut(auth);
    });

    onAuthStateChanged(auth, (user) => {
      if (user) {
        overlay.style.display = "none";
        logoutPill.style.display = "inline-block";
      } else {
        overlay.style.display = "flex";
        logoutPill.style.display = "none";
      }
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attach);
  } else {
    attach();
  }
}

mountPrivateLockOverlay();

export {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDocs,
  increment,
  serverTimestamp,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
};

// ===== CENTRAL BUSINESS RULES (Single Source of Truth) =====
export const PORTAL_CONFIG = {
  brandName: "Magiclifes",
  pageSize: 25,

  adminChargePct: 10,

  plans: {
    CP10: {
      code: "CP10",
      label: "Channel Partner 10 PV",
      entryPv: 10,
      pairPayoutPct: 50,
      weakerSideResetAfterClosing: true,
      powerSideCarryForward: true
    },
    TR100: {
      code: "TR100",
      label: "Self Development Training 100 PV",
      entryPv: 100,
      pairPayoutPct: 50,
      weakerSideResetAfterClosing: true,
      powerSideCarryForward: true
    },
    SMPL190: {
      code: "SMPL190",
      label: "Global SMPL 190 PV",
      entryPv: 190,
      pairPayoutPct: 50,
      weakerSideResetAfterClosing: true,
      powerSideCarryForward: true
    }
  },

  trainingAndProductPool: {
    royaltyPct: 18,
    directPct: 4,
    pointsAnnualCompoundingPct: 12
  },

  services: {
    RIDE_2W: {
      name: "Two-Wheeler Ride",
      sacCode: "9964",
      minFare: 40,
      perKmRate: 9,
      maxKm: 25,
      gstRatePct: 5,
      pvPct: 1,
      adminChargePct: 10
    },
    RIDE_3W: {
      name: "Three-Wheeler Ride",
      sacCode: "9964",
      minFare: 60,
      perKmRate: 15,
      maxKm: null,
      gstRatePct: 5,
      pvPct: 1,
      adminChargePct: 10
    },
    RIDE_4W: {
      name: "Four-Wheeler Ride",
      sacCode: "9964",
      minFare: 200,
      includedKm: 10,
      extraPerKmRate: 20,
      maxKm: null,
      gstRatePct: 5,
      pvPct: 1,
      adminChargePct: 10
    }
  }
};

// ===== HELPER: Balanced Ride Fare, +5% GST, -10% Admin Charge, -1% PV Reserve =====
export function calculateRideFare(serviceCode, rawKm) {
  const km = Number(rawKm);
  if (!Number.isFinite(km) || km <= 0) {
    return { error: "Sahi distance (km) dalein." };
  }

  let r = null;
  let baseFare = 0;

  if (serviceCode === "RIDE_2W") {
    r = PORTAL_CONFIG["services"]["RIDE_2W"];
    if (km > r["maxKm"]) {
      return { error: `Two-Wheeler max limit ${r["maxKm"]} km hai.` };
    }
    baseFare = Math.max(r["minFare"], Math.round(km * r["perKmRate"]));
  } else if (serviceCode === "RIDE_3W") {
    r = PORTAL_CONFIG["services"]["RIDE_3W"];
    baseFare = Math.max(r["minFare"], Math.round(km * r["perKmRate"]));
  } else if (serviceCode === "RIDE_4W") {
    r = PORTAL_CONFIG["services"]["RIDE_4W"];
    const extraKm = Math.max(0, km - r["includedKm"]);
    baseFare = Math.round(r["minFare"] + extraKm * r["extraPerKmRate"]);
  } else {
    return { error: "Invalid service selected." };
  }

  const gst = Number(((baseFare * r["gstRatePct"]) / 100).toFixed(2));
  const customerTotalBill = Number((baseFare + gst).toFixed(2));
  const adminCharge = Number(((baseFare * r["adminChargePct"]) / 100).toFixed(2));
  const pvReserve = Number(((baseFare * r["pvPct"]) / 100).toFixed(2));
  const netPartner = Number((baseFare - adminCharge - pvReserve).toFixed(2));

  return {
    service: r["name"],
    sacCode: r["sacCode"],
    km,
    baseFare,
    gstRatePct: r["gstRatePct"],
    gst,
    customerTotalBill,
    adminCharge,
    pv: pvReserve,
    pvReserve,
    netPartner
  };
}

// ===== HELPER: Points Growth (12% p.a. compounding) =====
export function calculateCompoundedPoints(principalPoints, daysElapsed) {
  const rate = PORTAL_CONFIG["trainingAndProductPool"]["pointsAnnualCompoundingPct"] / 100;
  const years = Math.max(0, Number(daysElapsed) || 0) / 365;
  return Number((Number(principalPoints || 0) * Math.pow(1 + rate, years)).toFixed(2));
}

// ===== HELPER: Deduction Waterfall (10% Admin Charge + TDS) =====
export function calculatePayoutWaterfall(grossAmount, tdsPct = 5) {
  const gross = Math.max(0, Number(grossAmount) || 0);
  const adminCharge = Number(((gross * PORTAL_CONFIG["adminChargePct"]) / 100).toFixed(2));
  const afterAdmin = Number((gross - adminCharge).toFixed(2));
  const tds = Number(((afterAdmin * Number(tdsPct || 0)) / 100).toFixed(2));
  const netPayable = Number((afterAdmin - tds).toFixed(2));
  return { gross, adminCharge, tds, netPayable };
}