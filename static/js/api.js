/* 极简 API 客户端：REST + SSE，错误统一抛 {code, message} */
(function (global) {
  'use strict';

  async function request(method, url, body) {
    const opt = { method: method, headers: {} };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    const res = await fetch(url, opt);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = { raw: text }; }
    if (!res.ok) {
      const err = new Error((data && (data.detail || data.message)) || ('HTTP ' + res.status));
      err.code = (data && data.code) || 'HTTP_' + res.status;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function sse(url, body, onEvent) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok || !res.body) {
      const text = await res.text();
      let msg = text;
      try { msg = JSON.parse(text).detail; } catch (e) {}
      throw new Error(msg || ('SSE HTTP ' + res.status));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        let event = 'message';
        let data = '';
        chunk.split('\n').forEach(line => {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        });
        if (data) {
          try { onEvent(event, JSON.parse(data)); } catch (e) { /* 忽略坏帧 */ }
        }
      }
    }
  }

  global.API = {
    get: (url, params) => {
      if (params) {
        const q = new URLSearchParams();
        Object.keys(params).forEach(k => {
          if (params[k] !== undefined && params[k] !== null) q.append(k, params[k]);
        });
        url += (url.includes('?') ? '&' : '?') + q.toString();
      }
      return request('GET', url);
    },
    post: (url, body) => request('POST', url, body),
    sse: sse,
    profile: (userId) => request('GET', `/api/upgrade/profile/${userId}`),
    missions: (userId) => request('GET', `/api/upgrade/mission/${userId}`)
  };
})(window);
