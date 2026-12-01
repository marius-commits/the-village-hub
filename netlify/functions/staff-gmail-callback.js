// GET /.netlify/functions/staff-gmail-callback
//
// Google redirects the staff browser here after they consent. The code is
// exchanged for a refresh token, kept only when the mailbox is
// hello@villagehub.co.za and the scope is gmail.readonly. Nothing is sent.

const L = require('./_lib');
const G = require('./_gmail_oauth');

function run(event, deps) {
  return G.runCallback(event, {
    env: deps.env,
    db: deps.db,
    fetch: deps.fetch,
    redirectUri: deps.redirectUri,
    serviceSecret: deps.serviceSecret,
  });
}

exports.run = run;

exports.handler = function (event) {
  return run(event, {
    env: process.env,
    db: G.supabaseDb(L),
    fetch: global.fetch,
    serviceSecret: process.env.SUPABASE_SERVICE_ROLE_KEY,
  });
};
