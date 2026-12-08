'use strict';
// Plain statements about a coin's public numbers. They report what is on the chain now and predict nothing.
function coinNotes(oc) {
  const out = [], add = (level, text) => out.push({ level, text });
  const pct = (n) => n.toFixed(n < 10 ? 2 : 1) + '%';
  if (oc.authority) {
    add(oc.authority.mint ? 'warn' : 'good', oc.authority.mint ? 'Someone can still create more of this token (mint authority is set).' : 'No one can create more of this token.');
    add(oc.authority.freeze ? 'warn' : 'good', oc.authority.freeze ? 'Someone can freeze wallets holding this token.' : 'No one can freeze wallets holding this token.');
  }
  if (oc.devHoldPct != null) add(oc.devHoldPct > 10 ? 'warn' : 'info', 'The launch wallet holds ' + pct(oc.devHoldPct) + ' of supply.');
  if (oc.top10Pct != null) add(oc.top10Pct > 30 ? 'warn' : 'info', 'The 10 largest wallets hold ' + pct(oc.top10Pct) + ' of supply (pool excluded).');
  if (oc.launch && !oc.launch.capped) add(oc.launch.wallets > 2 ? 'warn' : 'info', oc.launch.wallets ? oc.launch.wallets + ' other wallet(s) bought in the launch block or the next one.' : 'No other wallet bought in the launch block or the next one.');
  if (!out.length) add('info', 'The chain did not answer just now. Try again in a minute.');
  return out;
}
module.exports = { coinNotes };
