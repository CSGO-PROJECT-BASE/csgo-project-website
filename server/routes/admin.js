// The answers behind the staff page, for admins only.

"use strict";

const express = require("express");
const adminDb = require("../lib/adminDb");
const dbHealth = require("../lib/dbHealth");
const { requireAuthApi, requireWhitelistApi, requireAdminApi } = require("../lib/authMiddleware");

const router = express.Router();

router.use(requireAuthApi, requireWhitelistApi, requireAdminApi);

// System tab - live reachability of the three DB pools plus which optional
// integrations are turned on. See server/lib/dbHealth.js's header for why
// this exists: every one of these already fails gracefully elsewhere in the
// app, which is correct for a visitor but meant an outage was previously
// only visible in server logs.
router.get("/health", async (req, res) => {
  try {
    const [pools, integrations] = await Promise.all([
      dbHealth.getDbHealth(),
      Promise.resolve(dbHealth.getIntegrationStatus())
    ]);
    res.json({ ...pools, integrations });
  } catch (e) {
    console.error("Failed to load system health:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/summary", async (req, res) => {
  try {
    res.json({ summary: await adminDb.getSummary() });
  } catch (e) {
    console.error("Failed to load admin summary:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/audit-log", async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.slice(0, 64) : "";
    const action = typeof req.query.action === "string" ? req.query.action.slice(0, 32) : "";
    res.json({ entries: await adminDb.getAuditLog(req.query.limit, search, action) });
  } catch (e) {
    console.error("Failed to load admin audit log:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/audit-log/actions", async (req, res) => {
  try {
    res.json({ actions: await adminDb.getAuditLogActionTypes() });
  } catch (e) {
    console.error("Failed to load audit log action types:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/reports", async (req, res) => {
  try {
    const status = req.query.status === "open" ? "open" : "all";
    res.json({ reports: await adminDb.getReports(status, req.query.limit) });
  } catch (e) {
    console.error("Failed to load player reports:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.post("/reports/:id/resolve", async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    if (!Number.isInteger(reportId) || reportId <= 0) {
      return res.status(400).json({ error: "invalid_report_id" });
    }
    const result = await adminDb.resolveReport(reportId, req.session.steamId);
    if (!result.ok) {
      const status = result.error === "forbidden" ? 403 : 400;
      return res.status(status).json({ error: result.error });
    }
    res.json({ ok: true });
  } catch (e) {
    console.error("Failed to resolve report:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/players/search", async (req, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 64) : "";
    res.json({ players: await adminDb.searchPlayers(q) });
  } catch (e) {
    console.error("Failed to search players:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/players/:steamId", async (req, res) => {
  try {
    const steamId = typeof req.params.steamId === "string" ? req.params.steamId : "";
    if (!/^\d{17}$/.test(steamId)) return res.status(400).json({ error: "invalid_steam_id" });
    const dossier = await adminDb.getPlayerDossier(steamId);
    if (!dossier) return res.status(404).json({ error: "not_found" });
    res.json({ player: dossier });
  } catch (e) {
    console.error("Failed to load player dossier:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/trades", async (req, res) => {
  try {
    res.json({ trades: await adminDb.getTrades(req.query.limit) });
  } catch (e) {
    console.error("Failed to load trades:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/trades/:id/items", async (req, res) => {
  try {
    const tradeId = Number(req.params.id);
    if (!Number.isInteger(tradeId) || tradeId <= 0) {
      return res.status(400).json({ error: "invalid_trade_id" });
    }
    res.json({ items: await adminDb.getTradeItems(tradeId) });
  } catch (e) {
    console.error("Failed to load trade items:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

router.get("/market-sales", async (req, res) => {
  try {
    res.json({ sales: await adminDb.getMarketSales(req.query.limit) });
  } catch (e) {
    console.error("Failed to load market sales:", e);
    res.status(500).json({ error: "internal_error" });
  }
});

module.exports = router;
