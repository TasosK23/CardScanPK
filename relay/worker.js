// Relay for PSA graded prices (Cloudflare Worker). The price service does not answer web apps
// directly, so the app asks here. Only this app may use it, only for one kind of lookup, and the
// key is passed along without being stored or logged.
const APP = 'https://tasosk23.github.io';

export default {
  async fetch(request) {
    const cors = {
      'Access-Control-Allow-Origin': APP,
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin'
    };
    const reply = (text, status) => new Response(text, { status, headers: cors });
    const id = new URL(request.url).searchParams.get('tcgPlayerId') || '';
    if (request.headers.get('Origin') !== APP) return reply('PSA relay is running.', 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET' || !/^\d{1,12}$/.test(id)) return reply('Bad request', 400);
    const answer = await fetch('https://www.pokemonpricetracker.com/api/v2/cards?includeEbay=true&tcgPlayerId=' + id,
      { headers: { Authorization: request.headers.get('Authorization') || '' } });
    return new Response(answer.body, { status: answer.status, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
};
