// Magiclifes Unified Portal — Central Configuration & Business Rules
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

// Re-export Firestore helpers so every page stays clean and light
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
  serverTimestamp
};

// ===== CENTRAL BUSINESS RULES (Single Source of Truth) =====
export const PORTAL_CONFIG = {
  brandName: "Magiclifes",
  pageSize: 25, // Never load entire collections — fast even at lakhs of members

  // Universal Admin Charge applied across ALL plans, commissions & Ride service
  adminChargePct: 10,

  // Binary Plans (separate IDs per plan; weaker side PV becomes ZERO after session closing)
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

  // Self Development Training & Product Pool (NO binary mix)
  trainingAndProductPool: {
    royaltyPct: 18,
    directPct: 4,
    pointsAnnualCompoundingPct: 12 // Shown to members purely as growing Points & Reward
  },

  // Ride / Transport Service Rules (modular — add more services anytime)
  services: {
    RIDE_2W: {
      name: "Two-Wheeler Ride",
      minFare: 40,       // Minimum Rs 40 even below 4 km
      perKmRate: 9,      // Rs 9 / km
      maxKm: 25,         // Maximum 25 km
      pvPct: 1,          // 1% PV generated on fare
      adminChargePct: 10 // 10% Admin Charge
    },
    RIDE_4W: {
      name: "Four-Wheeler Ride",
      minFare: 200,      // Minimum Rs 200 up to 10 km
      includedKm: 10,
      extraPerKmRate: 20, // Rs 20 / km after 10 km
      maxKm: null,
      pvPct: 1,           // 1% PV generated on fare
      adminChargePct: 10  // 10% Admin Charge
    }
  }
};

// ===== HELPER: Exact Ride Fare, 1% PV & 10% Admin Charge =====
export function calculateRideFare(serviceCode, rawKm) {
  const km = Number(rawKm);
  if (!Number.isFinite(km) || km <= 0) {
    return { error: "Sahi distance (km) dalein." };
  }

  if (serviceCode === "RIDE_2W") {
    const r = PORTAL_CONFIG.services.RIDE_2W;
    if (km > r.maxKm) {
      return { error: `Two-Wheeler max limit ${r.maxKm} km hai.` };
    }
    const fare = Math.max(r.minFare, Math.round(km * r.perKmRate));
    const pv = Number(((fare * r.pvPct) / 100).toFixed(2));
    const adminCharge = Number(((fare * r.adminChargePct) / 100).toFixed(2));
    const netPartner = Number((fare - adminCharge).toFixed(2));
    return { service: r.name, km, fare, pv, adminCharge, netPartner };
  }

  if (serviceCode === "RIDE_4W") {
    const r = PORTAL_CONFIG.services.RIDE_4W;
    const extraKm = Math.max(0, km - r.includedKm);
    const fare = Math.round(r.minFare + extraKm * r.extraPerKmRate);
    const pv = Number(((fare * r.pvPct) / 100).toFixed(2));
    const adminCharge = Number(((fare * r.adminChargePct) / 100).toFixed(2));
    const netPartner = Number((fare - adminCharge).toFixed(2));
    return { service: r.name, km, fare, pv, adminCharge, netPartner };
  }

  return { error: "Invalid service selected." };
}

// ===== HELPER: Points Growth (12% p.a. compounding) =====
export function calculateCompoundedPoints(principalPoints, daysElapsed) {
  const rate = PORTAL_CONFIG.trainingAndProductPool.pointsAnnualCompoundingPct / 100;
  const years = Math.max(0, Number(daysElapsed) || 0) / 365;
  return Number((Number(principalPoints || 0) * Math.pow(1 + rate, years)).toFixed(2));
}

// ===== HELPER: Deduction Waterfall (10% Admin Charge + TDS) =====
export function calculatePayoutWaterfall(grossAmount, tdsPct = 5) {
  const gross = Math.max(0, Number(grossAmount) || 0);
  const adminCharge = Number(((gross * PORTAL_CONFIG.adminChargePct) / 100).toFixed(2));
  const afterAdmin = Number((gross - adminCharge).toFixed(2));
  const tds = Number(((afterAdmin * Number(tdsPct || 0)) / 100).toFixed(2));
  const netPayable = Number((afterAdmin - tds).toFixed(2));
  return { gross, adminCharge, tds, netPayable };
}
