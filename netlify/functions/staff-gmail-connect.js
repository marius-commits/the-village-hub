// GET  /.netlify/functions/staff-gmail-connect
//   -> { connected, mailbox, client }  (no token)
// POST /.netlify/functions/staff-gmail-connect
//   -> { url }  Google's consent screen, gmail.readonly only
//
// Approved staff only. This function does not send mail.

const L = require('./_lib');
const G = require('./_gmail_oauth');

function run(event, deps) {
  return G.runConnect(event, {
    lib: deps.lib,
    env: deps.env,
    db: deps.db,
    redirectUri: deps.redirectUri,
  });
}

exports.run = run;

exports.handler = function (event) {
  return run(event, {
    lib: L,
    env: process.env,
    db: G.supabaseDb(L),
  });
};
