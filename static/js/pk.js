/* WebSocket PK 客户端：断线自动重连；判分与计时全在服务端 */
(function (global) {
  'use strict';

  class PKClient {
    constructor(handlers) {
      this.h = handlers || {};
      this.ws = null;
      this.pid = null;
      this.token = '';
      this.room = null;
      this.mode = '1v1';
      this.nickname = '选手';
      this.userId = '';
      this.manualClose = false;
      this.retry = 0;
      this.reconnectTimer = null;
    }

    connect(roomCode, nickname, mode, userId) {
      this.mode = mode || '1v1';
      this.room = roomCode;
      this.nickname = nickname || '选手';
      this.userId = userId || '';
      this.manualClose = false;
      this.retry = 0;
      clearTimeout(this.reconnectTimer);
      if (this.ws) { try { this.ws.close(); } catch (e) {} }
      const key = `zj_pk_token_${this.mode}_${this.room}_${this.nickname}`;
      this.tokenKey = key;
      this.token = sessionStorage.getItem(key) || '';
      this._open();
    }

    _open() {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${proto}://${location.host}/ws/pk/${encodeURIComponent(this.room)}` +
        `?nickname=${encodeURIComponent(this.nickname)}&mode=${encodeURIComponent(this.mode)}` +
        `&token=${encodeURIComponent(this.token)}&user_id=${encodeURIComponent(this.userId || '')}`;
      this.ws = new WebSocket(url);
      this.h.onStatus && this.h.onStatus(this.retry ? `重连中（${this.retry}/5）…` : '连接中…');

      this.ws.onopen = () => {
        this.retry = 0;
        this.h.onStatus && this.h.onStatus('已连接 · 等待开始');
      };

      this.ws.onmessage = ev => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        switch (msg.type) {
          case 'joined':
            this.pid = msg.pid;
            this.token = msg.token || this.token;
            if (this.token) sessionStorage.setItem(this.tokenKey, this.token);
            this.h.onMember && this.h.onMember(msg.member_count);
            this.h.onStatus && this.h.onStatus(msg.reconnected ? '已恢复对局' :
              (this.mode === 'class' ? '课堂房间已就绪' : '等待对手…'));
            break;
          case 'lobby':
          case 'left':
            this.h.onBoard && this.h.onBoard(msg.leaderboard || msg.players);
            this.h.onMember && this.h.onMember(msg.member_count);
            if (msg.restarted) this.h.onRestart && this.h.onRestart(msg);
            break;
          case 'leaderboard':
            this.h.onBoard && this.h.onBoard(msg.leaderboard);
            this.h.onMember && this.h.onMember(msg.member_count);
            break;
          case 'ghost_joined': this.h.onGhost && this.h.onGhost(msg); break;
          case 'ghost_removed':
            this.h.onGhostRemoved && this.h.onGhostRemoved(msg);
            this.h.onBoard && this.h.onBoard(msg.leaderboard);
            this.h.onMember && this.h.onMember(msg.member_count);
            break;
          case 'start':
            this.h.onStatus && this.h.onStatus('对局开始');
            this.h.onStart && this.h.onStart();
            break;
          case 'question': this.h.onQuestion && this.h.onQuestion(msg); break;
          case 'answer_result': this.h.onAnswerResult && this.h.onAnswerResult(msg); break;
          case 'answered': this.h.onAnswered && this.h.onAnswered(msg); break;
          case 'reveal': this.h.onReveal && this.h.onReveal(msg); break;
          case 'teacher_sync': this.h.onTeacherSync && this.h.onTeacherSync(msg); break;
          case 'finished': this.h.onFinished && this.h.onFinished(msg); break;
          case 'integrity_warning': this.h.onIntegrity && this.h.onIntegrity(msg); break;
          case 'custom_added': this.h.onCustomAdded && this.h.onCustomAdded(msg); break;
          case 'error':
            this.h.onError && this.h.onError(msg.code === 'ROOM_FULL' ? '房间已满，请更换房号' : '连接异常');
            break;
          default: break;
        }
      };

      this.ws.onerror = () => this.h.onError && this.h.onError('连接失败，正在尝试恢复');
      this.ws.onclose = () => {
        this.h.onStatus && this.h.onStatus('连接已断开');
        if (this.manualClose || !this.room) return;
        if (this.retry >= 5) {
          this.h.onError && this.h.onError('多次重连失败，请检查网络后重新加入');
          return;
        }
        this.retry += 1;
        this.reconnectTimer = setTimeout(() => this._open(), Math.min(5000, this.retry * 1000));
      };
    }

    _send(payload) {
      if (!this.ws || this.ws.readyState !== 1) return false;
      this.ws.send(JSON.stringify(payload));
      return true;
    }

    answer(choice) { return this._send({ type: 'answer', choice }); }
    startClass(filters) { return this._send({ type: 'start', filters: filters || {} }); }
    restart() { return this._send({ type: 'restart' }); }
    addQuestion(q) { return this._send({ type: 'add_question', ...q }); }
    syncTo(payload) { return this._send({ type: 'teacher_sync', ...payload }); }
    integrity(event) { return this._send({ type: 'integrity', event }); }

    close() {
      this.manualClose = true;
      clearTimeout(this.reconnectTimer);
      if (this.ws) { try { this.ws.close(); } catch (e) {} }
      this.ws = null;
    }
  }

  global.PKClient = PKClient;
})(window);
