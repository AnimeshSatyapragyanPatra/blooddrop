import { balanceView, statement } from "../lib/credits.js";

/**
 * GET /api/me/credits
 *
 * A donor's own credit, and the ledger that explains it. Scoped to the
 * caller: credit is personal and non-transferable, so there is no path here
 * to anybody else's balance.
 */
export async function myCredits(req, res) {
  const [balance, rows] = await Promise.all([balanceView(req.user.id), statement(req.user.id)]);
  res.json({ ...balance, entries: rows });
}
