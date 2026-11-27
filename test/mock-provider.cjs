'use strict';
const { createServer } = require('node:http');
const model = 'bridge-test-chat';
const answer = 'Bridge stream verified.';
createServer(async (req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }));
  }
  if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const common = { id: 'bridge-fixture', created: 1, model };
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ...common, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }] }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason) => res.write(`data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  send({ role: 'assistant', content: 'Bridge stream ' }, null);
  setTimeout(() => {
    send({ content: 'verified.' }, null);
    send({}, 'stop');
    res.end('data: [DONE]\n\n');
  }, 300);
}).listen(19777, '127.0.0.1');
