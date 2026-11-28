// One companion turn: a spoken/typed message, a glance at the shared screen, or both.
import { guard, fail } from './_lib.js';
import { runTurn } from './_turn.js';

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  try {
    res.status(200).json(await runTurn(req.body || {}));
  } catch (error) {
    fail(res, error);
  }
}
