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
const { FieldValue, FieldPath, Timestamp } = admin.firestore;

const FORCE_TEST = String(process.env.FORCE_TEST || "").toLowerCase() === "true";
const RUN_MODE = String(process.env.RUN_MODE || "auto").trim().toLowerCase();

// Exact same tiers as closing.html
const BOARD_PV_TIERS = {
  CP10: [10, 20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 10240],
  TR100: [100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 102400],
  SMPL190: [190, 560, 1120, 2240, 4480, 8960, 17920, 35840, 71680, 143360, 286720],
};

// Exact same royalty slabs as closing.html (18% total: 2/2/3/3/4/4%)
const ROYALTY_SLABS = [
  { board: 1, pct: 2 },
  { board: 3, pct: 2 },
  { board: 5, pct: 3 },
  { board: 7, pct: 3 },
  { board: 9, pct: 4 },
  { board: 11, pct: 4 },
];

const PLANS = ["CP10", "TR100", "SMPL190"];
const PAGE_SIZE = 500;
const MAX_BATCH_OPS = 400; // Firestore max is 500 ops per batch

function pad2(n) {
  return String(n).padStart(2, "0");
}

function getIstIsoWeekKey(d) {
  const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${pad2(weekNo)}`;
}

function getIstPeriodKeys(dInput = null) {
  const d = dInput || getIstNow();
  const y = d.getFullYear();
  const mo = pad2(d.getMonth() + 1);
  const da = pad2(d.getDate());
  return {
    dateKey: `${y}-${mo}-${da}`,
    weekKey: getIstIsoWeekKey(d),
    monthKey: `${y}-${mo}`,
    yearKey: `${y}`,
  };
}

function buildIncomeStatsFields(existingStats, addNet, keys) {
  const add = Number(Number(addNet || 0).toFixed(2));
  if (add <= 0) return {};
  const st = existingStats && typeof existingStats === "object" ? existingStats : {};
  const curLife = Number(st.lifetimeNet || 0);
  const curDay = st.dailyKey === keys.dateKey ? Number(st.dailyNet || 0) : 0;
  const curWeek = st.weekKey === keys.weekKey ? Number(st.weeklyNet || 0) : 0;
  const curMonth = st.monthKey === keys.monthKey ? Number(st.monthlyNet || 0) : 0;
  const curYear = st.yearKey === keys.yearKey ? Number(st.yearlyNet || 0) : 0;
  return {
    "incomeStats.lifetimeNet": Number((curLife + add).toFixed(2)),
    "incomeStats.dailyKey": keys.dateKey,
    "incomeStats.dailyNet": Number((curDay + add).toFixed(2)),
    "incomeStats.weekKey": keys.weekKey,
    "incomeStats.weeklyNet": Number((curWeek + add).toFixed(2)),
    "incomeStats.monthKey": keys.monthKey,
    "incomeStats.monthlyNet": Number((curMonth + add).toFixed(2)),
    "incomeStats.yearKey": keys.yearKey,
    "incomeStats.yearlyNet": Number((curYear + add).toFixed(2)),
    "incomeStats.updatedAtMs": Date.now(),
  };
}

function getIstNow() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs + 5.5 * 3600000);
}

function getIstSlotInfo() {
  const d = getIstNow();
  const y = d.getFullYear();
  const mo = pad2(d.getMonth() + 1);
  const da = pad2(d.getDate());
  const hh = d.getHours();
  const mm = d.getMinutes();
  const dateKey = `${y}-${mo}-${da}`;
  const compactDate = `${y}${mo}${da}`;
  const prevMonthDate = new Date(y, d.getMonth() - 1, 1);
  const prevMonthKey = `${prevMonthDate.getFullYear()}-${pad2(prevMonthDate.getMonth() + 1)}`;
  const prevMonthCompact = `${prevMonthDate.getFullYear()}${pad2(prevMonthDate.getMonth() + 1)}`;

  const inWindow = hh >= 6 && (hh < 21 || (hh === 21 && mm <= 15));
  const isDailySummaryWindow = hh === 21 && mm >= 1;
  const isMonthlySummaryWindow = d.getDate() === 1 && hh === 0;

  const slotHH = hh === 21 ? 21 : hh;
  const slotMin = hh === 21 ? 0 : Math.floor(mm / 10) * 10;
  const slotKey = `AUTO-${compactDate}-${pad2(slotHH)}${pad2(slotMin)}`;

  return {
    inWindow,
    isDailySummaryWindow,
    isMonthlySummaryWindow,
    slotKey,
    dateKey,
    compactDate,
    prevMonthKey,
    prevMonthCompact,
    day: d.getDate(),
    hh,
    mm,
  };
}

function getIstDayRangeTimestamps(dateKey) {
  const start = new Date(`${dateKey}T00:00:00.000+05:30`);
  const end = new Date(`${dateKey}T23:59:59.999+05:30`);
  return {
    startTs: Timestamp.fromDate(start),
    endTs: Timestamp.fromDate(end),
  };
}

function getIstMonthRangeTimestamps(monthKey) {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr); // 1-12
  const lastDay = new Date(y, m, 0).getDate();
  const start = new Date(`${yStr}-${mStr}-01T00:00:00.000+05:30`);
  const end = new Date(`${yStr}-${mStr}-${pad2(lastDay)}T23:59:59.999+05:30`);
  return {
    startTs: Timestamp.fromDate(start),
    endTs: Timestamp.fromDate(end),
  };
}

function calculatePayoutWaterfall(gross, tdsPct = 5) {
  const g = Number(Number(gross || 0).toFixed(2));
  const adminCharge = Number((g * 0.1).toFixed(2));
  const tds = Number(((g * Math.max(0, Number(tdsPct || 0))) / 100).toFixed(2));
  const netPayable = Math.max(0, Number((g - adminCharge - tds).toFixed(2)));
  return { gross: g, adminCharge, tds, netPayable };
}


function getBoardUnlockCost(tiers, targetBoard) {
  if (targetBoard < 2 || targetBoard > 11) return 0;
  const prevPv = Number(tiers[targetBoard - 2] || 0);
  return Number((prevPv * 0.5 * 4).toFixed(2));
}

function computeMemberUpgradePool(m, tiers) {
  const boards = (m && m.boards) || {};
  let highestActive = Math.min(11, Math.max(1, Number((m && m.currentBoard) || 1)));
  for (let b = 1; b <= 11; b++) {
    if (boards[String(b)] && boards[String(b)].active && b > highestActive) highestActive = b;
  }
  let sumBoardUpg = 0;
  for (let b = 1; b <= highestActive; b++) {
    const bo = boards[String(b)] || {};
    const pairPv = Number(tiers[b - 1] || 0);
    const grossPair = Number((pairPv * 0.5).toFixed(2));
    const totPairs = bo.totalPairs != null
      ? Number(bo.totalPairs)
      : (b === 1 ? Number((m && m.totalPairs) || 0) : 0);
    const fullCycles = Math.floor(Math.max(0, totPairs) / 8);
    const remPairs = Math.max(0, totPairs) % 8;
    const upgPairs = (fullCycles * 4) + Math.max(0, remPairs - 4);
    sumBoardUpg = Number((sumBoardUpg + (upgPairs * grossPair)).toFixed(2));
  }
  const storedUpg = Math.max(0, Number((m && m.upgradeWallet) || 0));
  const totalUpgHeld = Number(Math.max(storedUpg, sumBoardUpg).toFixed(2));
  let usedForUnlocked = 0;
  for (let k = 2; k <= highestActive; k++) {
    usedForUnlocked = Number((usedForUnlocked + getBoardUnlockCost(tiers, k)).toFixed(2));
  }
  const availablePool = Math.max(0, Number((totalUpgHeld - usedForUnlocked).toFixed(2)));
  return { highestActive, sumBoardUpg, storedUpg, totalUpgHeld, usedForUnlocked, availablePool };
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

      // Combined upgrade pool unlock check across ALL active boards (CP10 / TR100 / SMPL190 • B2-B11)
      {
        const poolInfo = computeMemberUpgradePool(m, tiers);
        const totalPoolAfter = Number((poolInfo.totalUpgHeld + addUpg).toFixed(2));
        let curHigh = Math.max(highestUnlocked, poolInfo.highestActive);
        let usedAfter = 0;
        for (let k = 2; k <= curHigh; k++) {
          usedAfter = Number((usedAfter + getBoardUnlockCost(tiers, k)).toFixed(2));
        }
        let availAfter = Number((totalPoolAfter - usedAfter).toFixed(2));
        while (curHigh < 11) {
          const nextB = curHigh + 1;
          const cost = getBoardUnlockCost(tiers, nextB);
          if (cost <= 0 || availAfter + 0.001 < cost) break;
          const nxtKey = String(nextB);
          upd[`boards.${nxtKey}.active`] = true;
          const existingNext = (m.boards || {})[nxtKey];
          if (!existingNext) {
            upd[`boards.${nxtKey}.leftPv`] = 0;
            upd[`boards.${nxtKey}.rightPv`] = 0;
            upd[`boards.${nxtKey}.cyclePairs`] = 0;
            upd[`boards.${nxtKey}.totalPairs`] = 0;
          }
          const boardPvAmt = Number(tiers[nextB - 1] || 0);
          if (boardPvAmt > 0 && m.parentId && m.parentId !== "ROOT") {
            const alreadyQueued = pendingBoardAchievements.some(a => a.targetBoard === nextB);
            if (!alreadyQueued) {
              pendingBoardAchievements.push({
                parentId: m.parentId,
                placement: m.placement,
                targetBoard: nextB,
                pvAmt: boardPvAmt,
              });
            }
          }
          availAfter = Number((availAfter - cost).toFixed(2));
          curHigh = nextB;
          highestUnlocked = nextB;
          memberChanged = true;
        }
      }

      if (memberChanged) {
        if (highestUnlocked > curBoard) upd.currentBoard = highestUnlocked;
        if (addCash > 0) {
          upd.cashWallet = FieldValue.increment(addCash);
          Object.assign(upd, buildIncomeStatsFields(m.incomeStats, addCash, getIstPeriodKeys()));
        }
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

function aggregateLedgerRows(rows) {
  const map = new Map();
  let totalGross = 0;
  let totalAdmin = 0;
  let totalTds = 0;
  let totalNet = 0;

  for (const r of rows) {
    const mid = String(r.memberId || "").trim().toUpperCase();
    if (!mid) continue;
    const gross = Number(r.gross || 0);
    const adminCharge = Number(r.adminCharge || 0);
    const tds = Number(r.tds || 0);
    const net = Number(r.net || 0);
    const st = r.payoutStatus === "PAID" ? "PAID" : "PENDING";

    totalGross += gross;
    totalAdmin += adminCharge;
    totalTds += tds;
    totalNet += net;

    if (!map.has(mid)) {
      map.set(mid, {
        memberId: mid,
        planCode: String(r.planCode || "").toUpperCase(),
        entriesCount: 0,
        pendingCount: 0,
        paidCount: 0,
        gross: 0,
        adminCharge: 0,
        tds: 0,
        net: 0,
        sources: new Set(),
        plans: new Set(),
        ledgerIds: [],
      });
    }
    const agg = map.get(mid);
    agg.entriesCount++;
    if (st === "PAID") agg.paidCount++;
    else agg.pendingCount++;
    agg.gross = Number((agg.gross + gross).toFixed(2));
    agg.adminCharge = Number((agg.adminCharge + adminCharge).toFixed(2));
    agg.tds = Number((agg.tds + tds).toFixed(2));
    agg.net = Number((agg.net + net).toFixed(2));
    if (r.sourceType) agg.sources.add(String(r.sourceType));
    if (r.planCode) agg.plans.add(String(r.planCode).toUpperCase());
    if (r.id) agg.ledgerIds.push(r.id);
  }

  const members = Array.from(map.values())
    .map((m) => ({
      memberId: m.memberId,
      planCode: Array.from(m.plans).join("/") || m.planCode,
      entriesCount: m.entriesCount,
      pendingCount: m.pendingCount,
      paidCount: m.paidCount,
      gross: m.gross,
      adminCharge: m.adminCharge,
      tds: m.tds,
      net: m.net,
      sources: Array.from(m.sources),
      ledgerIds: m.ledgerIds,
    }))
    .sort((a, b) => b.net - a.net || a.memberId.localeCompare(b.memberId));

  return {
    totalMembers: members.length,
    totalEntries: rows.length,
    gross: Number(totalGross.toFixed(2)),
    adminCharge: Number(totalAdmin.toFixed(2)),
    tds: Number(totalTds.toFixed(2)),
    net: Number(totalNet.toFixed(2)),
    members,
  };
}

// ===== DAILY 9:01 PM IST COMBINED MEMBER-WISE PAYOUT SUMMARY =====
async function generateDailySummary(dateKey, compactDate) {
  const docId = `DAILY-SUM-${compactDate}`;
  const sumRef = db.collection("closings").doc(docId);
  if (!FORCE_TEST) {
    const existing = await sumRef.get();
    if (existing.exists) {
      console.log(`Daily summary ${docId} already exists. Skipping.`);
      return { skipped: true, docId };
    }
  }

  const { startTs, endTs } = getIstDayRangeTimestamps(dateKey);
  const snap = await db
    .collection("tds_ledger")
    .where("createdAt", ">=", startTs)
    .where("createdAt", "<=", endTs)
    .get();

  const rows = [];
  snap.forEach((s) => rows.push({ id: s.id, ...s.data() }));
  const summary = aggregateLedgerRows(rows);

  const reportText = [
    `*MAGICLIFES — DAILY COMBINED PAYOUT (${dateKey})*`,
    `Summary ID: ${docId} | Time: 9:01 PM IST`,
    `Members: ${summary.totalMembers} | Total Entries: ${summary.totalEntries}`,
    `Gross: Rs.${summary.gross.toFixed(2)} | 10% Admin: Rs.${summary.adminCharge.toFixed(2)} | TDS: Rs.${summary.tds.toFixed(2)}`,
    `*Total Net Payable: Rs.${summary.net.toFixed(2)}*`,
    "---",
    ...summary.members.slice(0, 40).map((m) => `${m.memberId} (${m.entriesCount}x) -> Net Rs.${m.net.toFixed(2)}`),
  ].join("\n");

  await sumRef.set(
    {
      closingNo: docId,
      type: "DAILY_PAYOUT_SUMMARY",
      target: "ALL_PLANS",
      dateKey,
      count: summary.totalMembers,
      totalEntries: summary.totalEntries,
      gross: summary.gross,
      adminCharge: summary.adminCharge,
      tds: summary.tds,
      net: summary.net,
      members: summary.members,
      reportText,
      createdAtMs: Date.now(),
      createdAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  console.log(`Saved daily summary ${docId}: ${summary.totalMembers} members, Rs.${summary.net.toFixed(2)}`);
  return { skipped: false, docId, totalMembers: summary.totalMembers, net: summary.net };
}

// ===== MONTHLY 1ST-DAY 12:00 AM IST COMBINED 4% DIRECT/SELF + 18% ROYALTY =====
async function generateMonthlySummary(monthKey, monthCompact, tdsPct = 5) {
  const docId = `MONTHLY-SUM-${monthCompact}`;
  const sumRef = db.collection("closings").doc(docId);
  if (!FORCE_TEST) {
    const existing = await sumRef.get();
    if (existing.exists) {
      console.log(`Monthly summary ${docId} already exists. Skipping.`);
      return { skipped: true, docId };
    }
  }

  let direct4Count = 0;
  let direct4Gross = 0;
  let direct4Admin = 0;
  let direct4Tds = 0;
  let direct4Net = 0;

  let roy18Count = 0;
  let roy18Gross = 0;
  let roy18Admin = 0;
  let roy18Tds = 0;
  let roy18Net = 0;

  // Fetch member_sales once for both 4% and 18% Royalty pools
  const salesSnap = await db.collection("member_sales").get();
  const trReqSnap = await db.collection("training_requests").where("status", "==", "APPROVED").get();
  const globalSnap = await db.collection("stats").doc("global").get();
  const ridePv = globalSnap.exists ? Number(globalSnap.data().rideRoyaltyPv || 0) : 0;

  // PART A: Unsettled 4% Direct / Self Bonus
  const dirClosingNo = `AUTO-DIR4-${monthCompact}`;
  for (const s of salesSnap.docs) {
    const d = s.data() || {};
    if (d.fourPctSettled) continue;
    const pv = Number(d.totalPv || 0);
    if (pv <= 0) continue;
    const targetId = String(d.directBonusTo || d.memberId || "").trim().toUpperCase();
    const gross = Number(((pv * 4) / 100).toFixed(2));
    const wf = calculatePayoutWaterfall(gross, tdsPct);

    if (targetId && targetId !== "ADMIN_ROOT") {
      const tRef = db.collection("members").doc(targetId);
      const tSnap = await tRef.get();
      const tStats = tSnap.exists ? (tSnap.data() || {}).incomeStats : null;
      await tRef.update({
        cashWallet: FieldValue.increment(wf.netPayable),
        ...buildIncomeStatsFields(tStats, wf.netPayable, getIstPeriodKeys()),
      });
      await db.collection("tds_ledger").add({
        memberId: targetId,
        pan: d.memberPan || "NA",
        planCode: d.buyerPlanCode || "",
        sourceType: d.directBonusTargetType === "SPONSOR_WALLET" ? "DIRECT_4_SPONSOR" : "SELF_4_REPURCHASE",
        closingNo: dirClosingNo,
        gross: wf.gross,
        adminCharge: wf.adminCharge,
        tds: wf.tds,
        net: wf.netPayable,
        payoutStatus: "PENDING",
        tdsDepositStatus: "PENDING",
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    await db.collection("member_sales").doc(s.id).update({ fourPctSettled: true });
    direct4Count++;
    direct4Gross += wf.gross;
    direct4Admin += wf.adminCharge;
    direct4Tds += wf.tds;
    direct4Net += wf.netPayable;
  }

  if (direct4Count > 0) {
    await db.collection("closings").add({
      closingNo: dirClosingNo,
      type: "DIRECT_OR_SELF_4",
      target: "ALL_SALES",
      count: direct4Count,
      gross: Number(direct4Gross.toFixed(2)),
      adminCharge: Number(direct4Admin.toFixed(2)),
      tds: Number(direct4Tds.toFixed(2)),
      net: Number(direct4Net.toFixed(2)),
      reportText: [
        `*MAGICLIFES — AUTO 4% DIRECT/SELF CLOSING (${monthKey})*`,
        `Closing: ${dirClosingNo} | Bills: ${direct4Count}`,
        `Gross: Rs.${direct4Gross.toFixed(2)} | 10% Admin: Rs.${direct4Admin.toFixed(2)} | TDS: Rs.${direct4Tds.toFixed(2)}`,
        `*Total Net Credited: Rs.${direct4Net.toFixed(2)}*`,
      ].join("\n"),
      createdAtMs: Date.now(),
      createdAt: FieldValue.serverTimestamp(),
    });
    await db.collection("stats").doc("global").set(
      {
        totalAdminCharge: FieldValue.increment(Number(direct4Admin.toFixed(2))),
        totalTds: FieldValue.increment(Number(direct4Tds.toFixed(2))),
        totalPayouts: FieldValue.increment(Number(direct4Net.toFixed(2))),
      },
      { merge: true }
    );
  }

  // PART B: Unsettled TR100 18% Cumulative Royalty (2/2/3/3/4/4%)
  let prodPv = 0;
  salesSnap.docs.forEach((s) => {
    const d = s.data() || {};
    if (!d.royaltySettled) prodPv += Number(d.totalPv || 0);
  });
  let trPv = 0;
  trReqSnap.docs.forEach((s) => {
    const d = s.data() || {};
    if (!d.royaltySettled) trPv += Number(d.pv || 0);
  });
  const totalPoolPv = Number((prodPv + trPv + ridePv).toFixed(2));
  const royaltyRs = Number(((totalPoolPv * 18) / 100).toFixed(2));
  const royClosingNo = `AUTO-ROY18-${monthCompact}`;

  if (royaltyRs > 0) {
    const trSnap = await db.collection("members").where("planCode", "==", "TR100").get();
    const trMembers = [];
    const memberMap = {};
    trSnap.forEach((s) => {
      const d = s.data() || {};
      const b = Math.min(11, Math.max(1, Number(d.currentBoard || 1)));
      const obj = { id: s.id, pan: d.pan || "NA", board: b, pools: [], gross: 0, incomeStats: d.incomeStats || null };
      trMembers.push(obj);
      memberMap[obj.id] = obj;
    });

    ROYALTY_SLABS.forEach((sl) => {
      const poolRs = Number(((totalPoolPv * sl.pct) / 100).toFixed(2));
      const qual = trMembers.filter((m) => m.board >= sl.board);
      const perId = qual.length ? Number((poolRs / qual.length).toFixed(2)) : 0;
      qual.forEach((m) => {
        memberMap[m.id].pools.push(`B${sl.board}`);
        memberMap[m.id].gross += perId;
      });
    });

    const royPayouts = trMembers
      .filter((x) => x.pools.length > 0 && x.gross > 0)
      .map((x) => {
        const wf = calculatePayoutWaterfall(Number(x.gross.toFixed(2)), tdsPct);
        return {
          id: x.id,
          pan: x.pan,
          pools: x.pools.join("+"),
          gross: wf.gross,
          adminCharge: wf.adminCharge,
          tds: wf.tds,
          netPayable: wf.netPayable,
          incomeStats: x.incomeStats || null,
        };
      });

    if (royPayouts.length > 0) {
      for (const p of royPayouts) {
        await db.collection("members").doc(p.id).update({
          cashWallet: FieldValue.increment(p.netPayable),
          ...buildIncomeStatsFields(p.incomeStats, p.netPayable, getIstPeriodKeys()),
        });
        await db.collection("tds_ledger").add({
          memberId: p.id,
          pan: p.pan,
          planCode: "TR100",
          sourceType: `ROYALTY_${p.pools}`,
          closingNo: royClosingNo,
          gross: p.gross,
          adminCharge: p.adminCharge,
          tds: p.tds,
          net: p.netPayable,
          payoutStatus: "PENDING",
          tdsDepositStatus: "PENDING",
          createdAt: FieldValue.serverTimestamp(),
        });
        roy18Count++;
        roy18Gross += p.gross;
        roy18Admin += p.adminCharge;
        roy18Tds += p.tds;
        roy18Net += p.netPayable;
      }

      for (const s of salesSnap.docs) {
        if (!s.data().royaltySettled) {
          await db.collection("member_sales").doc(s.id).update({ royaltySettled: true });
        }
      }
      for (const s of trReqSnap.docs) {
        if (!s.data().royaltySettled) {
          await db.collection("training_requests").doc(s.id).update({ royaltySettled: true });
        }
      }
      await db.collection("stats").doc("global").set(
        {
          rideRoyaltyPv: 0,
          totalAdminCharge: FieldValue.increment(Number(roy18Admin.toFixed(2))),
          totalTds: FieldValue.increment(Number(roy18Tds.toFixed(2))),
          totalPayouts: FieldValue.increment(Number(roy18Net.toFixed(2))),
        },
        { merge: true }
      );
      await db.collection("closings").add({
        closingNo: royClosingNo,
        type: "MONTHLY_ROYALTY_18_CUMULATIVE",
        target: "TR100",
        count: roy18Count,
        gross: Number(roy18Gross.toFixed(2)),
        adminCharge: Number(roy18Admin.toFixed(2)),
        tds: Number(roy18Tds.toFixed(2)),
        net: Number(roy18Net.toFixed(2)),
        reportText: [
          `*MAGICLIFES — AUTO 18% CUMULATIVE ROYALTY (${monthKey})*`,
          `Closing: ${royClosingNo} | Pool PV: ${totalPoolPv.toFixed(2)}`,
          `Gross: Rs.${roy18Gross.toFixed(2)} | 10% Admin: Rs.${roy18Admin.toFixed(2)} | TDS: Rs.${roy18Tds.toFixed(2)}`,
          `*Total Net Credited: Rs.${roy18Net.toFixed(2)}*`,
        ].join("\n"),
        createdAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  }

  // PART C: Build combined MONTHLY_PAYOUT_SUMMARY (auto run + any manual 4%/Royalty entries from that month)
  const { startTs, endTs } = getIstMonthRangeTimestamps(monthKey);
  const [prevSnap, curDirSnap, curRoySnap] = await Promise.all([
    db.collection("tds_ledger").where("createdAt", ">=", startTs).where("createdAt", "<=", endTs).get(),
    db.collection("tds_ledger").where("closingNo", "==", dirClosingNo).get(),
    db.collection("tds_ledger").where("closingNo", "==", royClosingNo).get(),
  ]);

  const combinedMap = new Map();
  const addIfMonthly = (s) => {
    const d = s.data() || {};
    const src = String(d.sourceType || "").toUpperCase();
    if (src.includes("ROYALTY") || src.includes("4_")) {
      combinedMap.set(s.id, { id: s.id, ...d });
    }
  };
  prevSnap.forEach(addIfMonthly);
  curDirSnap.forEach((s) => combinedMap.set(s.id, { id: s.id, ...s.data() }));
  curRoySnap.forEach((s) => combinedMap.set(s.id, { id: s.id, ...s.data() }));

  const rows = Array.from(combinedMap.values());
  const summary = aggregateLedgerRows(rows);

  const reportText = [
    `*MAGICLIFES — MONTHLY COMBINED PAYOUT (${monthKey})*`,
    `Summary ID: ${docId} | Time: 1st Day 12:00 AM IST`,
    `4% Direct/Self: Rs.${direct4Net.toFixed(2)} (${direct4Count} bills)`,
    `18% Royalty: Rs.${roy18Net.toFixed(2)} (${roy18Count} IDs)`,
    `Total Members: ${summary.totalMembers} | Total Entries: ${summary.totalEntries}`,
    `*Combined Net Payable: Rs.${summary.net.toFixed(2)}*`,
  ].join("\n");

  await sumRef.set(
    {
      closingNo: docId,
      type: "MONTHLY_PAYOUT_SUMMARY",
      target: "ALL_PLANS",
      monthKey,
      count: summary.totalMembers,
      totalEntries: summary.totalEntries,
      direct4Count,
      direct4Net: Number(direct4Net.toFixed(2)),
      roy18Count,
      roy18Net: Number(roy18Net.toFixed(2)),
      gross: summary.gross,
      adminCharge: summary.adminCharge,
      tds: summary.tds,
      net: summary.net,
      members: summary.members,
      reportText,
      createdAtMs: Date.now(),
      createdAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  console.log(`Saved monthly summary ${docId}: ${summary.totalMembers} members, Rs.${summary.net.toFixed(2)}`);
  return { skipped: false, docId, totalMembers: summary.totalMembers, net: summary.net };
}

async function main() {
  const info = getIstSlotInfo();
  console.log("IST Slot:", info, "FORCE_TEST:", FORCE_TEST, "RUN_MODE:", RUN_MODE);

  const portalSnap = await db.collection("settings").doc("portal").get();
  const tdsPct = Number((portalSnap.exists && portalSnap.data().defaultTdsPct) || 5);

  if (RUN_MODE === "daily_summary") {
    await generateDailySummary(info.dateKey, info.compactDate);
    return;
  }
  if (RUN_MODE === "monthly_summary") {
    await generateMonthlySummary(info.prevMonthKey, info.prevMonthCompact, tdsPct);
    return;
  }

  // Automatic Daily 9:01 PM IST Combined Summary
  if (info.isDailySummaryWindow) {
    await generateDailySummary(info.dateKey, info.compactDate);
  }

  // Automatic Monthly 1st-Day 12:00 AM IST Combined 4% + 18% Royalty Summary
  if (info.isMonthlySummaryWindow) {
    await generateMonthlySummary(info.prevMonthKey, info.prevMonthCompact, tdsPct);
  }

  const portalMode = portalSnap.exists ? String(portalSnap.data().mode || "AUTO").toUpperCase() : "AUTO";
  const isForceOpen24x7 = portalMode === "OPEN";
  if (!FORCE_TEST && !isForceOpen24x7 && !info.inWindow) {
    console.log("Outside 06:00 AM - 09:00 PM IST window (and Force Open 24x7 is OFF). Skipping.");
    return;
  }

  const currentSlotKey = info.slotKey.replace(/^AUTO-/, "");
  const results = [];

  // PLAN-INDEPENDENT QUEUE: Read ONLY 3 tiny docs (closing_queue/CP10, TR100, SMPL190).
  // Only plans with status === "REQUESTED" and targetSlot <= currentSlotKey are executed!
  for (const planCode of PLANS) {
    const qRef = db.collection("closing_queue").doc(planCode);
    let qData = null;
    if (!FORCE_TEST) {
      const qSnap = await qRef.get();
      qData = qSnap.exists ? (qSnap.data() || {}) : null;
      const isRequested = qData && qData.status === "REQUESTED";
      const targetSlot = qData ? String(qData.targetSlot || "") : "";
      if (!isRequested || !targetSlot || targetSlot > currentSlotKey) {
        console.log(`[${planCode}] Skipping (status=${qData ? qData.status : "NONE"}, target=${targetSlot || "-"}, cur=${currentSlotKey})`);
        continue;
      }
      // Lock per plan using transaction so duplicate runs never double-close
      const locked = await db.runTransaction(async (tx) => {
        const snap = await tx.get(qRef);
        const cur = snap.exists ? (snap.data() || {}) : {};
        if (cur.status !== "REQUESTED") return false;
        if (cur.lastCompletedSlot && cur.lastCompletedSlot === targetSlot) return false;
        tx.set(qRef, {
          status: "RUNNING",
          runningSlot: targetSlot,
          runningAtMs: Date.now(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        return true;
      });
      if (!locked) {
        console.log(`[${planCode}] Already running/completed for ${targetSlot}. Skipping.`);
        continue;
      }
    }

    const planSlotKey = FORCE_TEST
      ? `GHTEST-${planCode}-${String(Date.now()).slice(-6)}`
      : `AUTO-${String((qData && qData.targetSlot) || currentSlotKey)}`;

    try {
      const r = await processPlan(planCode, planSlotKey, tdsPct);
      results.push(r);
      console.log("Plan result:", JSON.stringify(r));
      await qRef.set({
        status: "IDLE",
        lastCompletedSlot: (qData && qData.targetSlot) || currentSlotKey,
        lastCompletedAtMs: Date.now(),
        lastPairsClosed: Number(r.totalPairs || 0),
        targetSlot: "",
        runningSlot: "",
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (planErr) {
      console.error(`[${planCode}] Closing error:`, planErr);
      await qRef.set({
        status: "REQUESTED",
        lastError: String(planErr && planErr.message ? planErr.message : planErr).slice(0, 180),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      throw planErr;
    }
  }
  console.log("Plan-independent auto closing check complete:", JSON.stringify({ currentSlotKey, isForceOpen24x7, ranCount: results.length, results }));
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
