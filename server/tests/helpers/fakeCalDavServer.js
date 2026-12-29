// A tiny in-memory calendar server that behaves like iCloud where it matters:
// every file has a version (ETag), and "only if" headers are respected.

const http = require('node:http');

const CALENDAR_PATH = '/home/calendar/';

async function startFakeCalDavServer({ password = 'app-password' } = {}) {
  const files = new Map(); // path -> { text, version }
  let isSubscribed = false;
  let dropsNextUpdate = false;
  let nextVersion = 1;

  const store = (path, text) => files.set(path, { text, version: `"v${nextVersion++}"` });

  function listFiles() {
    const responses = [...files].map(([path, file]) => `
      <response>
        <href>${path}</href>
        <propstat><prop>
          <getetag>${file.version.replaceAll('"', '&quot;')}</getetag>
          <C:calendar-data><![CDATA[${file.text}]]></C:calendar-data>
        </prop></propstat>
      </response>`);
    return `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${responses.join('')}</multistatus>`;
  }

  function describeCalendar() {
    const type = isSubscribed ? '<CS:subscribed/>' : '<collection/>';
    return `<multistatus xmlns="DAV:" xmlns:CS="http://calendarserver.org/ns/"><response>
      <href>${CALENDAR_PATH}</href>
      <propstat><prop><resourcetype>${type}</resourcetype></prop></propstat>
    </response></multistatus>`;
  }

  // Returns [status, body, headers].
  function handle(method, path, headers, body) {
    const expected = `Basic ${Buffer.from(`me@icloud.com:${password}`).toString('base64')}`;
    if (headers.authorization !== expected) return [401];
    if (method === 'REPORT') return [207, listFiles()];
    if (method === 'PROPFIND') return [207, describeCalendar()];

    const file = files.get(path);
    if (headers['if-none-match'] === '*' && file) return [412];
    if (headers['if-match'] && headers['if-match'] !== file?.version) return [412];

    if (method === 'PUT') {
      store(path, body);
      return [201];
    }
    if (!file) return [404];
    if (method === 'GET') return [200, file.text, { etag: file.version }];
    if (method === 'DELETE') {
      files.delete(path);
      return [204];
    }
    return [405];
  }

  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const [status, text = '', headers = {}] = handle(request.method, request.url, request.headers, body);
      if (dropsNextUpdate && request.method === 'PUT' && request.headers['if-match']) {
        dropsNextUpdate = false;
        request.socket.destroy();
        return;
      }
      response.writeHead(status, headers);
      response.end(text);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });

  return {
    calendarUrl: `http://127.0.0.1:${server.address().port}${CALENDAR_PATH}`,
    files,
    // Adds or replaces a file, as if it were changed on a phone.
    putFromPhone: (name, text) => store(`${CALENDAR_PATH}${name}.ics`, text),
    // The next change is saved, but the connection drops before the reply.
    dropNextUpdate: () => { dropsNextUpdate = true; },
    makeSubscribed: () => { isSubscribed = true; },
    read: (name) => files.get(`${CALENDAR_PATH}${name}.ics`)?.text,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

module.exports = { startFakeCalDavServer };
