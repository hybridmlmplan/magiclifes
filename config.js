// Magiclifes Unified Portal — Central Configuration & Business Rules
// Firebase Project: magiclifes-f3ff2 (Cloud Firestore, asia-south1 Mumbai)

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getFirestore, collection, doc, getDoc, setDoc, updateDoc, addDoc,
  query, where, orderBy, limit, startAfter, getDocs, increment, serverTimestamp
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
export {
  collection, doc, getDoc, setDoc, updateDoc, addDoc,
  query, where, orderBy, limit, startAfter, getDocs, increment, serverTimestamp
};

export const PORTAL_CONFIG = {
  brandName: "Magiclifes",
  pageSize: 25,
  adminChargePct: 10,
  plans: {
    CP10: { code: "CP10", label: "Channel Partner 10 PV", entryPv: 10, pairPayoutPct: 50, weakerSideResetAfterClosing: true, powerSideCarryForward: true },
    TR100: { code: "TR100", label: "Self Development Training 100 PV", entryPv: 100, pairPayoutPct: 50, weakerSideResetAfterClosing: true, powerSideCarryForward: true },
    SMPL190: { code: "SMPL190", label: "Global SMPL 190 PV", entryPv: 190, pairPayoutPct: 50, weakerSideResetAfterClosing: true, powerSideCarryForward: true }
  },
  trainingAndProductPool: {
    royaltyPct: 18,
    directPct: 4,
    pointsAnnualCompoundingPct: 12
  },
  services: {
    RIDE_2W: { name: "Two-Wheeler Ride", sacCode: "9964", minFare: 40, perKmRate: 9, maxKm: 25, gstRatePct: 5, pvPct: 1, adminChargePct: 10 },
    RIDE_4W: { name: "Four-Wheeler Ride", sacCode: "9964", minFare: 200, includedKm: 10, extraPerKmRate: 20, maxKm: null, gstRatePct: 5, pvPct: 1, adminChargePct: 10 }
  }
};

export function calculateRideFare(serviceCode, rawKm) {
  const km = Number(rawKm);
  if (!Number.isFinite(km) || km <= 0) return { error: "Sahi distance (km) dalein." };

  let r = null, baseFare = 0;
  if (serviceCode === "RIDE_2W") {
    r = PORTAL_CONFIG.services.RIDE_2W;
    if (km > r.maxKm) return { error: `Two-Wheeler max limit ${r.maxKm} km hai.` };
    baseFare = Math.max(r.minFare, Math.round(km * r.perKmRate));
  } else if (serviceCode === "RIDE_4W") {
    r = PORTAL_CONFIG.services.RIDE_4W;
    const extraKm = Math.max(0, km - r.includedKm);
    baseFare = Math.round(r.minFare + extraKm * r.extraPerKmRate);
  } else {
    return { error: "Invalid service selected." };
  }

  const gst = Number(((baseFare * r.gstRatePct) / 100).toFixed(2));
  const customerTotalBill = Number((baseFare + gst).toFixed(2));
  const adminCharge = Number(((baseFare * r.adminChargePct) / 100).toFixed(2));
  const pvReserve = Number(((baseFare * r.pvPct) / 100).toFixed(2));
  const netPartner = Number((baseFare - adminCharge - pvReserve).toFixed(2));

  return { service: r.name, sacCode: r.sacCode, km, baseFare, gstRatePct: r.gstRatePct, gst, customerTotalBill, adminCharge, pv: pvReserve, pvReserve, netPartner };
}

export function calculateCompoundedPoints(principalPoints, daysElapsed) {
  const rate = PORTAL_CONFIG.trainingAndProductPool.pointsAnnualCompoundingPct / 100;
  const years = Math.max(0, Number(daysElapsed) || 0) / 365;
  return Number((Number(principalPoints || 0) * Math.pow(1 + rate, years)).toFixed(2));
}

export function calculatePayoutWaterfall(grossAmount, tdsPct = 5) {
  const gross = Math.max(0, Number(grossAmount) || 0);
  const adminCharge = Number(((gross * PORTAL_CONFIG.adminChargePct) / 100).toFixed(2));
  const afterAdmin = Number((gross - adminCharge).toFixed(2));
  const tds = Number(((afterAdmin * Number(tdsPct || 0)) / 100).toFixed(2));
  const netPayable = Number((afterAdmin - tds).toFixed(2));
  return { gross, adminCharge, tds, netPayable };
          }
