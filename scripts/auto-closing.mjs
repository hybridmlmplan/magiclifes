
import admin from "firebase-admin";

const rawCreds = process.env.FIREBASE_SERVICE_ACCOUNT || "";
if (!rawCreds.trim()) {
  console.error("ERROR: FIREBASE_SERVICE_ACCOUNT secret is missing.");
  process.exit(1);
}

let serviceAccount;
try {
  serviceAccount = JSON.parse(rawCreds);
} catch (err) {
  console.error("ERROR: FIREBASE_SERVICE_ACCOUNT is not valid JSON:", err.message);
  process.exit(1);
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const db = admin.firestore();
const { FieldValue, FieldPath } = admin.firestore;

const FORCE_TEST = String(process.env.FORCE_TEST || "").toLowerCase() === "true";

// Exact same tiers as closing.html
const BOARD_PV_TIERS = {
  CP10: [10, 20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 10240],
  TR100: [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 102400],
  SMPL190: [190, 560, 1120, 2240, 4480, 8960, 17920, 35840, 71680, 143360, 286720],
};

const PLANS = ["CP10", "TR100", "SMPL190"];
const PAGE_SIZE = 500;
const MAX_BATCH_OPS = 400; // Firestore max is 500 ops per batch

function pad2(n) {
  return String(n).padStart(2, "0");
}

function getIstSlotInfo() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const d = new Date(utcMs + 5.5 * 3600000);
  const y = d.getFullYear();
  const mo = pad2(d.getMonth() + 1);
  const da = pad2(d.getDate());
  const hh = d.getHours();
  const mm = d.getMinutes();
  const inWindow = hh >= 6 && (hh < 21 || (hh === 21 && mm <= 15));
  const slotHH = hh === 21 ? 21 : hh;
  const slotMin = hh === 21 ? 0 : Math.floor(mm / 10) * 10;
  const slotKey = `AUTO-${y}${mo}${da}-${pad2(slotHH)}${pad2(slotMin)}`;
  return { inWindow, slotKey, hh, mm };
}

function calculatePayoutWaterfall(gross, tdsPct = 5) {
  const g = Number(Number(gross || 0).toFixed(2));
  const adminCharge = Number((g * 0.1).toFixed(2));
  const afterAdmin = Math.max(0, Number((g - adminCharge).toFixed(2)));
  const tds = Number(((afterAdmin * Math.max(0, Number(tdsPct || 0))) / 100).toFixed(2));
  const netPayable = Math.max(0, Number((afterAdmin - tds).toFixed(2)));
  return { gross: g, adminCharge, tds, netPayable };
}

function getMemberBoardState(m, b) {
  const boards = m.boards || {};
  const key = String(b);
  if (b === 1) {
    const b1 = boards["1"] || null;
    const bb1 = boards["b1"] || null;
    const rootL = Number(m.leftPv || 0);
    const rootR = Number(m.rightPv || 0);
    const b1L = b1 ? Number(b1.leftPv || 0) : 0;
    const b1R = b1 ? Number(b1.rightPv || 0) : 0;
    const bb1L = bb1 ? Number(bb1.leftPv || 0) : 0;
    const bb1R = bb1 ? Number(bb1.rightPv || 0) : 0;
    return {
      active: true,
      leftPv: Math.max(rootL, b1L, bb1L),
      rightPv: Math.max(rootR, b1R, bb1R),
      cyclePairs: Number(b1 && b1.cyclePairs != null ? b1.cyclePairs : m.cyclePairs || 0),
      totalPairs: Number(b1 && b1.totalPairs != null ? b1.totalPairs : m.totalPairs || 0),
    };
  }
  if (boards[key]) {
    return {
      active: Boolean(boards[key].active),
      leftPv: Number(boards[key].leftPv || 0),
      rightPv: Number(boards[key].rightPv || 0),
      cyclePairs: Number(boards[key].cyclePairs || 0),
      totalPairs: Number(boards[key].totalPairs || 0),
    };
  }
  const curB = Number(m.currentBoard || 1);
  return { active: b <= curB, leftPv: 0, rightPv: 0, cyclePairs: 0, totalPairs: 0 };
}

async function propagateBoardAchievementPv(planCode, startParentId, startSide, targetBoard, pvAmt) {
  const pv = Number(pvAmt || 0);
  if (pv <= 0 || targetBoard < 2 || targetBoard > 11) return;
  let curParent = String(startParentId || "").trim().toUpperCase();
  let curSide = startSide === "RIGHT" ? "RIGHT" : "LEFT";
  const visited = new Set();
  let steps = 0;
  while (curParent && curParent !== "ROOT" && steps < 200) {
    if (visited.has(curParent)) break;
    visited.add(curParent);
    const pRef = db.collection("members").doc(curParent);
    const pSnap = await pRef.get();
    if (!pSnap.exists) break;
    const pd = pSnap.data() || {};
    if (pd.planCode && pd.planCode !== planCode) break;
    const bKey = String(targetBoard);
    // ACTIVE SENIOR ONLY (NON-RETROACTIVE): Only credit seniors already active on this exact board.
    // Inactive seniors keep their full team underneath and start fresh at 0/0 PV when they unlock later.
    const isSeniorActiveOnBoard =
      Number(pd.currentBoard || 1) >= targetBoard ||
      Boolean(pd.boards && pd.boards[bKey] && pd.boards[bKey].active);
    if (isSeniorActiveOnBoard) {
      await pRef.update({
        [curSide === "RIGHT" ? `boards.${bKey}.rightPv` : `boards.${bKey}.leftPv`]: FieldValue.increment(pv),
      });
    }
    curParent = String(pd.parentId || "").trim().toUpperCase();
    curSide = pd.placement === "RIGHT" ? "RIGHT" : "LEFT";
    steps++;
  }
}

async function processPlan(planCode, slotKey, tdsPct = 5) {
  const tiers = BOARD_PV_TIERS[planCode] || BOARD_PV_TIERS.CP10;
  let lastDoc = null;
  let scanned = 0;
  let totalPairs = 0;
  let cashCount = 0;
  let upgCount = 0;
  let sumGross = 0;
  let sumAdmin = 0;
  let sumTds = 0;
  let sumNet = 0;
  let sumUpg = 0;
  const closingNo = `${slotKey}-${planCode}`;

  while (true) {
    let q = db
      .collection("members")
      .where("planCode", "==", planCode)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);

    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;

    let batch = db.batch();
    let ops = 0;
    const flush = async () => {
      if (ops > 0) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    };

    for (const docSnap of snap.docs) {
      scanned++;
      const m = docSnap.data() || {};
      const curBoard = Math.min(11, Math.max(1, Number(m.currentBoard || 1)));
      const upd = {};
      let memberChanged = false;
      let highestUnlocked = curBoard;
      let addCash = 0;
      let addUpg = 0;
      const pendingBoardAchievements = [];

      for (let b = 1; b <= 11; b++) {
        const st = getMemberBoardState(m, b);
        if (!st.active && b > curBoard) continue;
        const pairPv = tiers[b - 1];
        const lpv = st.leftPv;
        const rpv = st.rightPv;
        if (lpv < pairPv || rpv < pairPv) continue;

        // 1 pair/board/session • Power carry-forward • Weaker side ZERO
        const newL = lpv >= rpv ? Number((lpv - pairPv).toFixed(2)) : 0;
        const newR = rpv > lpv ? Number((rpv - pairPv).toFixed(2)) : 0;
        const nextCycle = (st.cyclePairs % 8) + 1;
        const nextTotalPairs = st.totalPairs + 1;
        const isCash = nextCycle <= 4;
        const unlockNext = nextCycle === 8 && b < 11;
        const gross = Number((pairPv * 0.5).toFixed(2));
        const wf = isCash
          ? calculatePayoutWaterfall(gross, tdsPct)
          : { gross, adminCharge: 0, tds: 0, netPayable: 0 };

        const bKey = String(b);
        upd[`boards.${bKey}.active`] = true;
        upd[`boards.${bKey}.leftPv`] = newL;
        upd[`boards.${bKey}.rightPv`] = newR;
        upd[`boards.${bKey}.cyclePairs`] = nextCycle;
        upd[`boards.${bKey}.totalPairs`] = nextTotalPairs;

        if (b === 1) {
          upd.leftPv = newL;
          upd.rightPv = newR;
          upd.cyclePairs = nextCycle;
          upd.totalPairs = nextTotalPairs;
          upd["boards.b1.leftPv"] = newL;
          upd["boards.b1.rightPv"] = newR;
        }

        if (unlockNext) {
          const nxtKey = String(b + 1);
          upd[`boards.${nxtKey}.active`] = true;
          const existingNext = (m.boards || {})[nxtKey];
          if (!existingNext) {
            upd[`boards.${nxtKey}.leftPv`] = 0;
            upd[`boards.${nxtKey}.rightPv`] = 0;
            upd[`boards.${nxtKey}.cyclePairs`] = 0;
            upd[`boards.${nxtKey}.totalPairs`] = 0;
          }
          if (b + 1 > highestUnlocked) {
            highestUnlocked = b + 1;
            const newBoard = b + 1;
            const boardPvAmt = Number(tiers[newBoard - 1] || 0);
            if (boardPvAmt > 0 && m.parentId && m.parentId !== "ROOT") {
              pendingBoardAchievements.push({
                parentId: m.parentId,
                placement: m.placement,
                targetBoard: newBoard,
                pvAmt: boardPvAmt,
              });
            }
          }
        }

        if (isCash) {
          addCash = Number((addCash + wf.netPayable).toFixed(2));
          cashCount++;
          sumAdmin += wf.adminCharge;
          sumTds += wf.tds;
          sumNet += wf.netPayable;

          const ledgerRef = db.collection("tds_ledger").doc();
          batch.set(ledgerRef, {
            memberId: docSnap.id,
            pan: m.pan || "NA",
            planCode,
            sourceType: `BINARY_B${b}`,
            closingNo,
            gross: wf.gross,
            adminCharge: wf.adminCharge,
            tds: wf.tds,
            net: wf.netPayable,
            payoutStatus: "PENDING",
            tdsDepositStatus: "PENDING",
            createdAt: FieldValue.serverTimestamp(),
          });
          ops++;
        } else {
          addUpg = Number((addUpg + gross).toFixed(2));
          upgCount++;
          sumUpg += gross;
        }

        sumGross += gross;
        totalPairs++;
        memberChanged = true;
      }

      if (memberChanged) {
        if (highestUnlocked > curBoard) upd.currentBoard = highestUnlocked;
        if (addCash > 0) upd.cashWallet = FieldValue.increment(addCash);
        if (addUpg > 0) upd.upgradeWallet = FieldValue.increment(addUpg);
        batch.update(docSnap.ref, upd);
        ops++;
        if (ops >= MAX_BATCH_OPS) await flush();
        for (const ach of pendingBoardAchievements) {
          await propagateBoardAchievementPv(planCode, ach.parentId, ach.placement, ach.targetBoard, ach.pvAmt);
        }
      }
    }

    await flush();
    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < PAGE_SIZE) break;
  }

  if (totalPairs > 0) {
    const reportText = [
      `*MAGICLIFES — GITHUB AUTO CLOSING (${planCode})*`,
      `Closing: ${closingNo} | Board Pairs: ${totalPairs}`,
      `Cash Pairs (1-4): ${cashCount} | Upgrade Pairs (5-8): ${upgCount}`,
      `Gross: Rs.${sumGross.toFixed(2)} | 10% Admin: Rs.${sumAdmin.toFixed(2)} | TDS: Rs.${sumTds.toFixed(2)}`,
      `*Cash Net Credited: Rs.${sumNet.toFixed(2)}*`,
      `Upgrade Held: Rs.${sumUpg.toFixed(2)}`,
      "Strict Rule: 1 Pair/Board/Session • Power Carry • Weaker ZERO.",
    ].join("\n");

    await db.collection("closings").add({
      closingNo,
      type: FORCE_TEST ? "GITHUB_TEST_BINARY" : "GITHUB_AUTO_10MIN_BINARY",
      target: planCode,
      count: totalPairs,
      cashCount,
      upgCount,
      gross: Number(sumGross.toFixed(2)),
      adminCharge: Number(sumAdmin.toFixed(2)),
      tds: Number(sumTds.toFixed(2)),
      net: Number(sumNet.toFixed(2)),
      upgradeHeld: Number(sumUpg.toFixed(2)),
      reportText,
      createdAtMs: Date.now(),
      createdAt: FieldValue.serverTimestamp(),
    });

    await db.collection("stats").doc("global").set(
      {
        totalAdminCharge: FieldValue.increment(Number(sumAdmin.toFixed(2))),
        totalTds: FieldValue.increment(Number(sumTds.toFixed(2))),
        totalPayouts: FieldValue.increment(Number(sumNet.toFixed(2))),
      },
      { merge: true }
    );
  }

  return { planCode, scanned, totalPairs, cashCount, upgCount, sumNet: Number(sumNet.toFixed(2)) };
}

async function main() {
  const info = getIstSlotInfo();
  console.log("IST Slot:", info, "FORCE_TEST:", FORCE_TEST);

  if (!FORCE_TEST && !info.inWindow) {
    console.log("Outside 06:00 AM - 09:00 PM IST window. Skipping.");
    return;
  }

  const portalSnap = await db.collection("settings").doc("portal").get();
  const closingMode = portalSnap.exists ? portalSnap.data().closingMode : "MANUAL";
  if (!FORCE_TEST && closingMode !== "AUTO_10MIN") {
    console.log(`closingMode is ${closingMode} (not AUTO_10MIN). Skipping.`);
    return;
  }

  const slotKey = FORCE_TEST ? `GHTEST-${String(Date.now()).slice(-6)}` : info.slotKey;

  if (!FORCE_TEST) {
    const lockRef = db.collection("settings").doc("closingLock");
    const acquired = await db.runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      const cur = snap.exists ? snap.data().lastSlotKey || "" : "";
      if (cur === slotKey) return false;
      tx.set(
        lockRef,
        {
          lastSlotKey: slotKey,
          source: "GITHUB_ACTIONS",
          updatedAtMs: Date.now(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return true;
    });

    if (!acquired) {
      console.log(`Slot ${slotKey} already locked/closed. Skipping.`);
      return;
    }
  }

  const tdsPct = Number((portalSnap.exists && portalSnap.data().defaultTdsPct) || 5);
  const results = [];
  for (const planCode of PLANS) {
    const r = await processPlan(planCode, slotKey, tdsPct);
    results.push(r);
    console.log("Plan result:", JSON.stringify(r));
  }
  console.log("Auto closing complete:", JSON.stringify({ slotKey, results }));
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
