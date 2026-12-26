const { createServer } = require('node:http');

const replies = new Map([
  ['git stats --short', {
    explanation: 'Git does not have a stats subcommand.',
    directFixes: ['git status --short'],
    debugSteps: [],
  }],
  ['service-probe inventory', {
    explanation: 'The inventory probe failed and its captured output gives no cause.',
    directFixes: [],
    debugSteps: ['Check the inventory service logs for the probe failure.'],
  }],
  ['dbcheck --url "$DATABASE_URL"', {
    explanation: 'The database rejected authentication.',
    directFixes: [],
    debugSteps: ['Check whether DATABASE_URL is set and verify its credentials securely.'],
  }],
]);

async function respond(request, response) {
  try {
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, messages } = JSON.parse(body);
    const user = messages.find(({ role }) => role === 'user').content;
    const payload = JSON.parse(user.slice(user.indexOf('\n{') + 1));
    const reply = replies.get(payload.command);
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions' || model !== 'repair-fixture'
      || !messages.some(({ role, content }) => role === 'system' && content.trim())
      || !payload.output || payload.context?.shell !== 'bash' || payload.context?.exitCode !== 1
      || (payload.command === 'service-probe inventory' && payload.capture?.truncated !== true)
      || !reply) {
      throw new Error('Unexpected Repair fixture request');
    }

    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(reply) } }],
      usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
    }));
  } catch {
    response.writeHead(400).end('Unexpected Repair fixture request');
  }
}

exports.startFixtureServer = async function startFixtureServer() {
  const server = createServer(respond);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
};
