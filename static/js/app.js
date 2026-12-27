/* 主控制器：FSM 会话 / 实操任务 / 测评 / AI 导师 / PK 接线 */
(function () {
  'use strict';

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  const state = {
    userId: null,
    nickname: null,
    sessionId: null,
    fsm: 'EXPLORING',
    packId: 'history_dynasty_silkroad',
    pack: null,
    sceneData: null,
    globe: null,
    mapMode: 'silk',
    journey: null,
    taskPassed: false,
    task: null,
    taskStart: 0,
    picked: null,
    passedLabs: 0,
    exam: { sessionId: null, questions: [], paper: null, startedAt: 0, timer: null, answers: {}, completed: false },
    lastResult: null,
    battle: null,
    tutorHistory: [],
    tutorBusy: false,
    pk: null,
    finaleOpen: false,
    finaleReturnFocus: null,
    finaleCloseTimer: null
  };

  /* ------------------------------------------------------------ 工具函数 */
  const fmtYear = y => {
    y = Math.round(y);
    return y < 0 ? `公元前 ${Math.abs(y)} 年` : `公元 ${y} 年`;
  };
  const fmtRange = (a, b) => {
    const f = v => (v < 0 ? '前' + Math.abs(v) : String(v));
    return `${f(a)} — ${f(b)}`;
  };
  const fmtLL = (lat, lon) =>
    `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;

  let toastTimer = null;
  function toast(msg, kind) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3200);
  }

  /* ------------------------------------------------------------ 丝路完结彩蛋 */
  const FINALE_SILK = {
    src: '/static/assets/silkroad-finale.mp4?v=h264-1',
    eyebrow: 'SILK ROAD · JOURNEY COMPLETE',
    title: '丝路全线贯通',
    sub: '19 站全部点亮 · 陆上＋海上丝绸之路已完成',
    badge: '🎉 全线通关',
    loading: '正在准备丝路彩蛋…'
  };
  const FINALE_MISSION = {
    src: '/static/assets/mission-finale.mp4?v=1',
    eyebrow: 'MAIN QUEST · ALL COMPLETE',
    title: '主线全部完成',
    sub: '六项历史探索主线全部达成 · 专属通关彩蛋',
    badge: '🏆 主线通关',
    loading: '正在准备主线彩蛋…'
  };
  const FINALE_DUNHUANG = {
    src: '/static/assets/dunhuang-finale.mp4?v=1',
    eyebrow: 'SILK ROAD · DUNHUANG UNLOCKED',
    title: '敦煌点亮',
    sub: '河西走廊西端枢纽 · 莫高窟开凿之地',
    badge: '🏜️ 敦煌通关',
    loading: '正在准备敦煌彩蛋…'
  };

  function updateFinaleControls() {
    const video = $('#finaleVideo');
    if (!video) return;
    $('#btnFinalePause').textContent = video.ended ? '↻ 重播' : video.paused ? '▶ 继续' : '⏸ 暂停';
    $('#btnFinaleSound').textContent = video.muted ? '🔇 静音' : '🔊 声音';
  }

  function clearFinaleAutoClose() {
    if (state.finaleCloseTimer) {
      clearTimeout(state.finaleCloseTimer);
      state.finaleCloseTimer = null;
    }
  }

  function scheduleFinaleAutoClose() {
    clearFinaleAutoClose();
    state.finaleCloseTimer = setTimeout(() => {
      if (state.finaleOpen && $('#finaleVideo')?.ended) closeSilkFinale();
    }, 1200);
  }

  async function playSilkFinale(opts) {
    const cfg = (opts && opts.src) ? opts : FINALE_SILK;
    const overlay = $('#silkFinale');
    const video = $('#finaleVideo');
    if (!overlay || !video) return;
    if (video.getAttribute('src') !== cfg.src) {
      video.setAttribute('src', cfg.src);
      video.load();
    }
    $('#finaleEyebrow').textContent = cfg.eyebrow;
    $('#finaleTitle').textContent = cfg.title;
    $('#finaleSub').textContent = cfg.sub;
    $('#finaleBadge').textContent = cfg.badge;
    $('#finaleLoading').textContent = cfg.loading;
    if (!state.finaleOpen) {
      clearFinaleAutoClose();
      state.finaleReturnFocus = document.activeElement;
      state.finaleOpen = true;
      overlay.classList.remove('ready');
      overlay.classList.add('active');
      overlay.setAttribute('aria-hidden', 'false');
      document.body.classList.add('finale-open');
      try { video.currentTime = 0; } catch (e) {}
    }
    if (video.readyState >= 2) overlay.classList.add('ready');
    video.muted = false;
    updateFinaleControls();
    try {
      await video.play();
    } catch (err) {
      // 浏览器限制有声自动播放时，静音兜底；学生可点击“开启声音”。
      video.muted = true;
      updateFinaleControls();
      try { await video.play(); } catch (e) {
        $('#finaleLoading').textContent = '点击视频播放按钮开始观看';
      }
    }
    updateFinaleControls();
    setTimeout(() => { if (state.finaleOpen) overlay.querySelector('.finale-shell').focus(); }, 180);
  }

  function closeSilkFinale() {
    if (!state.finaleOpen) return;
    const overlay = $('#silkFinale');
    const video = $('#finaleVideo');
    state.finaleOpen = false;
    clearFinaleAutoClose();
    video.pause();
    overlay.classList.remove('active');
    overlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('finale-open');
    setTimeout(() => {
      if (!state.finaleOpen) {
        overlay.classList.remove('ready');
        try { video.currentTime = 0; } catch (e) {}
        $('#finaleLoading').textContent = '正在准备彩蛋…';
      }
    }, 420);
    if (state.finaleReturnFocus && state.finaleReturnFocus.focus) state.finaleReturnFocus.focus();
  }

  async function toggleFinalePlayback() {
    clearFinaleAutoClose();
    const video = $('#finaleVideo');
    if (video.ended) {
      try { video.currentTime = 0; } catch (e) {}
    }
    if (video.paused || video.ended) {
      try { await video.play(); } catch (e) { toast('浏览器暂时无法播放，请再次点击画面', 'err'); }
    } else video.pause();
    updateFinaleControls();
  }

  function toggleFinaleSound() {
    const video = $('#finaleVideo');
    video.muted = !video.muted;
    updateFinaleControls();
  }

  function playMissionFinale() {
    return playSilkFinale(FINALE_MISSION);
  }

  function playDunhuangFinale() {
    return playSilkFinale(FINALE_DUNHUANG);
  }

  function setFSM(next) {
    state.fsm = next;
    const label = { EXPLORING: '自由探索', LAB_TASK: '实操中', EXAM_PK: '测评中', REVIEW: '复盘中' }[next];
    $('#hudState').textContent = label;
    const submitBtn = document.getElementById('btnSubmitLab');
    if (submitBtn) submitBtn.style.display = next === 'LAB_TASK' && state.task && !state.taskPassed ? 'block' : 'none';
    const nextBtn = document.getElementById('btnNextTask');
    if (nextBtn) nextBtn.style.display = 'none';
    const hintBtn = document.getElementById('btnLabHint');
    if (hintBtn) hintBtn.style.display = next === 'LAB_TASK' && state.task && !state.taskPassed ? 'block' : 'none';
    const exitBtn = document.getElementById('btnExitLab');
    if (exitBtn) exitBtn.style.display = next === 'LAB_TASK' ? 'block' : 'none';
    if (next !== 'LAB_TASK' && state.globe) {
      state.globe.showRoutes(true);
      state.globe.setJourneyMode(false);
    }
    $('#sceneHint').textContent = {
      EXPLORING: '在地球上点击任意位置即可落点（当前为自由探索）',
      LAB_TASK: '拖动时间轴选年份 → 在地球上点击落点 → 右侧提交判分',
      EXAM_PK: '测评中：拖动时间轴、旋转沙盘都不影响后端判分',
      REVIEW: '复盘态：可回看任意朝代疆域，或让导师逐题讲解'
    }[next];
  }

  /* ------------------------------------------------------------ 初始化 */
  async function boot() {
    // ?fresh=1（或 ?fresh=2 等）进入独立的"空白数据"账号：0 进度，不影响主账号
    const freshTag = new URLSearchParams(location.search).get('fresh');
    state.fresh = freshTag !== null;
    if (freshTag !== null) {
      const fk = 'zj_fresh_uid_' + (freshTag || '1');
      state.userId = localStorage.getItem(fk) || ('stu_' + Math.random().toString(36).slice(2, 8));
      localStorage.setItem(fk, state.userId);
      state.nickname = '新同学' + (freshTag && freshTag !== '1' ? freshTag : '');
    } else {
      state.userId = localStorage.getItem('zj_uid') || ('stu_' + Math.random().toString(36).slice(2, 8));
      state.nickname = localStorage.getItem('zj_name') || '历史同学';
      localStorage.setItem('zj_uid', state.userId);
    }

    try {
      const login = await API.post('/api/users/login', {
        user_id: state.userId, nickname: state.nickname
      });
      $('#userName').textContent = login.user.nickname;
      $('#userAvatar').textContent = login.user.nickname.slice(0, 1);

      const pack = await API.get('/api/pack/' + state.packId);
      state.pack = pack;

      // 记录打开页面时主线是否已全完成，作为“完成瞬间才弹彩蛋”的基线
      try {
        const m0 = await API.missions(state.userId);
        state._missionAllDone = !!(m0.stats && m0.stats.mission_total > 0 && m0.stats.mission_done >= m0.stats.mission_total);
      } catch (e) { state._missionAllDone = false; }

      let sess = null;
      const sessionKey = 'zj_session_' + state.userId;
      const savedSession = localStorage.getItem(sessionKey);
      if (savedSession) {
        try { sess = await API.get('/api/session/' + savedSession); }
        catch (e) { localStorage.removeItem(sessionKey); }
      }
      if (!sess) {
        sess = await API.post('/api/session/start', {
          user_id: state.userId, nickname: state.nickname, pack_id: state.packId
        });
      }
      state.sessionId = sess.session_id;
      localStorage.setItem(sessionKey, state.sessionId);
      state.exam.sessionId = localStorage.getItem('zj_exam_session_' + state.userId) || state.sessionId;
      if (state.exam.sessionId !== state.sessionId) {
        try {
          const examSess = await API.get('/api/session/' + state.exam.sessionId);
          sess = { ...sess, fsm_state: examSess.fsm_state, score: examSess.score };
        } catch (e) {
          state.exam.sessionId = state.sessionId;
          localStorage.removeItem('zj_exam_session_' + state.userId);
        }
      }
      state.exam.completed = sess.score !== null && sess.score !== undefined;
      setFSM(sess.fsm_state);

      state.sceneData = pack.scene;
      initGlobe();
      renderTicks();
      await loadJourney();
      if (state.fsm === 'LAB_TASK') {
        setMapMode('silk', true);
        state.globe.setJourneyMode(true, state.journey);
        if (state.journey.complete) renderJourneyComplete();
        else renderTask(state.journey.next_task, false);
      } else {
        renderJourneyPreview();
      }
      bindUI();
      setFSM(state.fsm);
      refreshUnlock();
      try {
        const savedPK = JSON.parse(sessionStorage.getItem('zj_pk_active') || 'null');
        if (savedPK && savedPK.room) {
          switchTab('pk');
          window.__restorePK(savedPK);
        }
      } catch (e) {}
      if (state.fsm === 'EXAM_PK') await startExam();
      if (state.fsm === 'REVIEW') await restoreExamResult();
    } catch (err) {
      const loading = $('#sceneLoading');
      if (loading) loading.textContent = '3D 沙盘加载失败：' + err.message + '，请刷新重试';
      toast('初始化失败：' + err.message, 'err');
      console.error(err);
    }
  }

  /* 战役 / 丝路双主题共用同一底图和相机，切换时不刷新页面。 */
  function syncMapModeUI(mode) {
    const battle = mode !== 'silk';
    state.mapMode = battle ? 'battle' : 'silk';
    const btn = $('#btnMapMode');
    if (btn) {
      btn.textContent = battle ? '⚔ 战役地球 ⇄' : '⇄ 丝路地球';
      btn.title = battle ? '切换到丝路地球' : '切换到战役地球';
      btn.classList.toggle('battle', battle);
      btn.classList.toggle('silk', !battle);
      btn.setAttribute('aria-label', btn.title);
    }
    ['btnSilk', 'btnMarkers'].forEach(id => { const el = $('#' + id); if (el) el.hidden = battle; });
    if ($('#btnRoute')) $('#btnRoute').hidden = true;
    if ($('#btnBattles')) $('#btnBattles').hidden = !battle;
    if ($('#dynBattles')) $('#dynBattles').hidden = !battle;
    const legend = $('.legend');
    if (legend) legend.classList.toggle('silk-mode', !battle);
    const scene = $('#scene');
    if (scene) scene.dataset.mapMode = state.mapMode;
    if ($('#btnRoute')) $('#btnRoute').classList.toggle('active', !!(state.globe && state.globe.routesOn));
    if ($('#btnMarkers')) $('#btnMarkers').classList.toggle('active', !!(state.globe && state.globe.markersOn));
    if ($('#btnBattles')) $('#btnBattles').classList.toggle('active', !!(state.globe && state.globe.battlesOn));
    if ($('#battleCard')) $('#battleCard').hidden = !battle || !state.battle || !!(state.globe && !state.globe.battlesOn);
    if ($('#sceneHint') && (!state.fsm || state.fsm === 'EXPLORING')) {
      $('#sceneHint').textContent = battle
        ? '战役地球：悬停战剑看战役，点击查看详情与课堂示意路线。'
        : '丝路地球：点击陆海路线与节点，进入贸易体验商旅行进。';
    }
  }

  function setMapMode(mode, silent) {
    const next = mode === 'silk' ? 'silk' : 'battle';
    if (state.globe) {
      state.globe.setMapMode(next);
      if (next === 'silk' && state.fsm !== 'LAB_TASK') {
        state.globe.showRoutes(true);
        state.globe.setJourneyMode(false);
      }
    }
    syncMapModeUI(next);
    if (!silent) toast(next === 'silk' ? '已切换到丝路地球：陆海丝路、节点与贸易' : '已切换到战役地球：朝代疆域、战剑与战术路线');
  }

  function initGlobe() {
    state.globe = new HistoryGlobe($('#scene'), {
      onPick: (lat, lon, node) => {
        state.picked = { lat: lat, lon: lon, node: node };
        $('#hudCoord').textContent = fmtLL(lat, lon);
        if (node && node.sides) {
          showBattleCard(node);
        } else if (node && node.kind) {
          toast(`${node.name}（${node.kind}）：${node.desc || node.hint || ''}`);
        } else if (node) {
          toast(`丝路节点：${node.name}（${node.hint || ''}）`);
        } else if (state.fsm === 'EXPLORING') {
          toast('已落点 ' + fmtLL(lat, lon) + '，可进入实操开始判分');
        }
      },
      onYearChange: (year, dyn) => syncYearUI(year, dyn),
      onModeChange: mode => syncMapModeUI(mode)
    });
    state.globe.setSceneData(state.sceneData);
    setMapMode(state.mapMode, true);
    const first = state.sceneData.dynasties[0];
    setYearSlider(first.map_year === undefined ? Math.round((first.start_year + first.end_year) / 2) : first.map_year);
    const params = new URLSearchParams(location.search);
    const sharedYear = Number(params.get('year'));
    if (params.has('year') && Number.isFinite(sharedYear) && sharedYear >= -260 && sharedYear <= 1949) setYearSlider(sharedYear);
    const sharedLat = Number(params.get('lat')), sharedLon = Number(params.get('lon'));
    if (params.has('lat') && params.has('lon') && Math.abs(sharedLat) <= 90 && Math.abs(sharedLon) <= 180) {
      state.picked = { lat: sharedLat, lon: sharedLon, node: null };
      state.globe.setUserMarker(sharedLat, sharedLon, '分享落点');
      state.globe.flyTo(sharedLat, sharedLon, 2.25);
      $('#hudCoord').textContent = fmtLL(sharedLat, sharedLon);
    }
    state.globe.drawFrame();
    $('#sceneLoading').classList.add('done');
    setTimeout(() => { const el = $('#sceneLoading'); if (el) el.hidden = true; }, 350);
    _fillCompareSelects();
  }

  function _fillCompareSelects() {
    const opts = state.sceneData.dynasties.map(d => `<option value="${d.id}">${d.full_name}</option>`).join('');
    const a = $('#compareA'), b = $('#compareB'), s = $('#syncDynasty');
    if (a && a.options.length === 0) a.innerHTML = opts;
    if (b && b.options.length === 0) b.innerHTML = opts;
    if (b) b.selectedIndex = Math.min(1, b.options.length - 1);
    if (s && s.options.length === 0) s.innerHTML = opts;
  }

  /* ------------------------------------------------------------ 时间轴 */
  function renderTicks() {
    const host = $('#ticks');
    host.innerHTML = '';
    const min = -260, max = 1949;
    state.sceneData.dynasties.forEach(d => {
      const btn = document.createElement('button');
      btn.textContent = d.name;
      const mid = (d.start_year + d.end_year) / 2;
      btn.style.left = ((mid - min) / (max - min)) * 100 + '%';
      btn.title = `${d.full_name} ${fmtRange(d.start_year, d.end_year)}`;
      btn.addEventListener('click', () => setYearSlider(d.map_year === undefined ? mid : d.map_year));
      host.appendChild(btn);
    });
  }

  function setYearSlider(year) {
    const slider = $('#yearSlider');
    slider.value = Math.round(year);
    const dyn = state.globe.setYear(Math.round(year));
    syncYearUI(Math.round(year), dyn);
  }

  function syncYearUI(year, dyn) {
    const slider = $('#yearSlider');
    if (Number(slider.value) !== year) slider.value = year;
    $('#hudYear').textContent = fmtYear(year);
    $('#timelineYear').textContent = fmtYear(year);
    if (dyn) {
      $('#hudDynasty').textContent = dyn.name;
      $('#hudRange').textContent = fmtRange(dyn.start_year, dyn.end_year);
      $('#hudSlogan').textContent = dyn.slogan;
    } else {
      $('#hudDynasty').textContent = '—';
      $('#hudRange').textContent = '非朝代存续期';
      $('#hudSlogan').textContent = '';
    }
    // 朝代概览卡
    $('#dynName').textContent = dyn ? dyn.full_name : '非朝代存续期';
    $('#dynRange').textContent = dyn ? fmtRange(dyn.start_year, dyn.end_year) : '';
    $('#dynSlogan').textContent = dyn ? dyn.slogan : '';
    $('#dynMapPeriod').textContent = dyn ? '地图时期：' + (dyn.map_period || '朝代代表性时期') : '';
    $('#dynMapNote').textContent = dyn ? (dyn.map_note || '疆域为课堂教学示意，非测绘依据。') : '';
    const facts = $('#dynFacts');
    facts.innerHTML = '';
    (dyn ? dyn.points : []).forEach(p => {
      const li = document.createElement('li');
      li.textContent = p;
      facts.appendChild(li);
    });
    $$('#ticks button').forEach((b, i) => {
      const d = state.sceneData.dynasties[i];
      b.classList.toggle('on', !!dyn && d.id === dyn.id);
    });
    // 本朝重大战役快捷入口
    const battleHost = $('#dynBattles');
    if (battleHost) {
      battleHost.innerHTML = '';
      const list = dyn ? (state.sceneData.battles || []).filter(b => b.dynasty_id === dyn.id) : [];
      if (list.length) {
        const head = document.createElement('span');
        head.className = 'dyn-battles-head';
        head.textContent = '本朝重大战役';
        battleHost.appendChild(head);
        list.forEach(b => {
          const chip = document.createElement('button');
          chip.className = 'battle-chip';
          chip.textContent = '⚔ ' + b.name;
          chip.title = fmtYear(b.year) + ' · ' + b.sides;
          chip.addEventListener('click', () => {
            state.globe.flyTo(b.lat, b.lon, 2.2);
            state.globe.setUserMarker(b.lat, b.lon, b.name);
            showBattleCard(b);
          });
          battleHost.appendChild(chip);
        });
      }
    }
  }

  /* ------------------------------------------------------------ 战役详情卡 */
  function showBattleCard(b) {
    state.battle = b;
    $('#battleName').textContent = b.name;
    $('#battleYear').textContent = fmtYear(b.year);
    const result = $('#battleResult');
    result.textContent = b.result;
    result.className = 'battle-result ' + (b.result === '胜' ? 'win' : b.result === '败' ? 'lose' : 'hold');
    $('#battleSides').textContent = '交战双方：' + b.sides;
    $('#battleTactic').textContent = b.tactic ? '关键战法：' + b.tactic : '';
    $('#battleTactic').style.display = b.tactic ? '' : 'none';
    $('#battleDesc').textContent = b.desc || '';
    $('#battleBackground').textContent = b.background || '暂无背景说明';
    $('#battleCourse').textContent = b.course || b.desc || '';
    $('#battleSignificance').textContent = b.significance || b.desc || '';
    $('#battlefield').textContent = '战场：' + (b.battlefield || '见地图标记');
    $('#battleForces').textContent = '兵力说明：' + (b.forces_note || '史料数字存在争议时不作精确统计。');
    const keys = $('#battleKeypoints');
    keys.innerHTML = '';
    (b.key_points || []).forEach(text => {
      const chip = document.createElement('span');
      chip.textContent = text;
      keys.appendChild(chip);
    });
    $('#battleCard').hidden = false;
    if (state.globe && state.globe.showBattlePlan) {
      state.globe.showBattlePlan(b);
      syncMapModeUI('battle');
      $('#battlePlan').textContent = '隐藏战术路线';
    }
  }

  /* ------------------------------------------------------------ 丝路逐步解锁实操 */
  async function loadJourney() {
    const data = await API.get('/api/lab/journey', { session_id: state.sessionId });
    state.journey = data.journey;
    if (state.globe) state.globe.setJourneyMode(state.fsm === 'LAB_TASK', state.journey);
    renderJourneyProgress(state.journey);
    return state.journey;
  }

  function renderJourneyProgress(journey) {
    if (!journey) return;
    const active = state.fsm === 'LAB_TASK';
    const completed = journey.completed || 0;
    const total = journey.total || 19;
    $('#journeyCount').textContent = `${completed} / ${total}`;
    $('#journeyBar').style.width = (completed / total * 100) + '%';
    $('#labProgress').textContent = `已解锁 ${completed}/${total} 站`;
    const restart = $('#btnRestartLab');
    if (restart) restart.style.display = completed > 0 ? 'block' : 'none';
    const waitingNext = active && state.taskPassed && !journey.complete;
    $('#journeyStage').textContent = !active ? '自由探索 · 完整丝路' :
      journey.complete ? '陆上＋海上丝路全线通关' :
      waitingNext ? `已解锁${state.task ? state.task.target_label : ''} · 等待下一站` : `第 ${journey.current_step} 站 · ${journey.next_task.target_label}`;
    $('#journeyHint').textContent = !active ? '完整路线持续显示；点击开始实操后才会隐藏，并从当前进度继续。' :
      journey.complete ? '19 个任务节点全部达标，陆海路线已经完整点亮。' :
      waitingNext ? `本站已完成，点击“下一站：${journey.next_task.target_label}”继续。` :
      `先调整年份，再定位${journey.next_task.target_label}；达标后点亮本段并解锁下一站。`;
    const done = new Set(journey.completed_node_ids || []);
    const nextId = active && journey.next_task ? journey.next_task.target_label : null;
    $('#journeySteps').innerHTML = (state.sceneData.nodes || []).map((node, i) => {
      const cls = done.has(node.id) ? 'done' : (node.name === nextId ? 'current' : '');
      const status = done.has(node.id) ? '已解锁' : cls === 'current' ? '当前任务' : '未解锁';
      return `<span class="journey-step ${cls}" title="${i + 1}. ${escapeHtml(node.name)} · ${status}">${i + 1}. ${escapeHtml(node.name)}</span>`;
    }).join('');
  }

  function renderJourneyPreview() {
    const journey = state.journey || { completed: 0, total: 19, complete: false };
    state.task = null;
    state.taskPassed = false;
    state.labKind = 'silk';
    $('#taskType').textContent = '丝路引导';
    $('#taskDifficulty').textContent = `${journey.completed}/${journey.total} 站`;
    $('#taskTitle').textContent = journey.complete ? '丝路全线已解锁' : '丝路逐步解锁';
    $('#taskPrompt').textContent = journey.complete
      ? '你已完成全部节点定位。可进入全线复习，或返回自由探索查看完整陆海丝路。'
      : '自由探索时可查看完整陆海丝路；开始实操后路线隐藏，按任务提示调整年份并定位节点，达标一站就解锁下一段路线。';
    $('#taskTarget').textContent = '陆上 12 站 → 海上 7 站';
    $('#taskYears').textContent = '按当前站点提示';
    $('#taskTolerance').textContent = '容差：节点时间 ±5 年 / 空间 3.5°';
    $('#btnStartLab').textContent = journey.complete ? '进入全线复习' : '开始丝路实操';
    $('#btnNextTask').style.display = 'none';
    $('#labResultCard').hidden = true;
    const submit = $('#btnSubmitLab');
    if (submit) submit.style.display = 'none';
    const hint = $('#btnLabHint');
    if (hint) hint.style.display = 'none';
    $('#btnReplayFinale').style.display = 'none';
    renderJourneyProgress(journey);
  }

  function renderJourneyComplete() {
    state.task = null;
    state.taskPassed = true;
    $('#taskType').textContent = '全线通关';
    $('#taskDifficulty').textContent = '19 / 19 站';
    $('#taskTitle').textContent = '陆上＋海上丝路全部解锁';
    $('#taskPrompt').textContent = '从长安到君士坦丁堡、从广州到亚丁及亚历山大港的课堂路线已全部点亮。你可以继续复习，或返回自由探索。';
    $('#taskTarget').textContent = '19 个节点全部完成';
    $('#taskYears').textContent = '已完成';
    $('#taskTolerance').textContent = '全部节点均已达标';
    $('#btnStartLab').textContent = '返回自由探索';
    $('#btnNextTask').style.display = 'none';
    const submit = $('#btnSubmitLab');
    if (submit) submit.style.display = 'none';
    const hint = $('#btnLabHint');
    if (hint) hint.style.display = 'none';
    $('#btnReplayFinale').style.display = 'block';
    renderJourneyProgress(state.journey);
  }

  function renderTask(task, preview) {
    if (preview || !task) { renderJourneyPreview(); return; }
    state.task = task;
    state.taskPassed = false;
    const journey = state.journey;
    const isDynasty = task.task_id.startsWith('lab_time_');
    state.labKind = isDynasty ? 'dynasty' : 'silk';
    const node = isDynasty ? null : (state.sceneData.nodes || []).find(n => n.name === task.target_label);
    $('#taskType').textContent = isDynasty ? '朝代定位 · 疆域实操' : `第 ${journey.current_step} 站 · ${node && node.route === 'sea' ? '海上丝路' : '陆上丝路'}`;
    $('#taskDifficulty').textContent = task.difficulty;
    $('#taskTitle').textContent = task.title;
    $('#taskPrompt').textContent = task.prompt + (node ? ' 提示：' + node.hint + '。' : '');
    $('#taskTarget').textContent = task.target_label || (task.target && task.target.label) || '—';
    const range = task.year_range || (task.target && task.target.year_range);
    $('#taskYears').textContent = range ? `${fmtYear(range[0])} — ${fmtYear(range[1])}` : '—';
    $('#taskTolerance').textContent = '容差：时间 ±5 年 / 空间 3.5°';
    $('#btnStartLab').textContent = isDynasty ? '当前朝代定位' : '查看当前任务';
    $('#btnNextTask').style.display = 'none';
    const submit = $('#btnSubmitLab');
    if (submit) submit.style.display = 'block';
    const hint = $('#btnLabHint');
    if (hint) hint.style.display = isDynasty ? 'none' : 'block';
    $('#btnReplayFinale').style.display = 'none';
    state.taskStart = performance.now();
    if (state.globe) { state.globe.clearUserMarker(); state.globe.clearTargetMarker(); }
    state.picked = null;
    $('#hudCoord').textContent = '未选择';
    $('#labResultCard').hidden = true;
    renderJourneyProgress(journey);
  }

  async function transitionMainToLab() {
    let current = await API.get('/api/session/' + state.sessionId);
    if (current.fsm_state === 'REVIEW') {
      await API.post(`/api/session/${state.sessionId}/transition`, { target: 'EXPLORING' });
      current.fsm_state = 'EXPLORING';
    }
    if (current.fsm_state !== 'LAB_TASK') {
      await API.post(`/api/session/${state.sessionId}/transition`, { target: 'LAB_TASK' });
    }
    setFSM('LAB_TASK');
  }

  async function startDynastyTask(taskId) {
    if (!taskId) { toast('朝代定位已完成', 'ok'); return; }
    try {
      switchTab('lab');
      await transitionMainToLab();
      setMapMode('silk', true);
      await loadJourney();
      state.globe.setJourneyMode(true, state.journey);
      const data = await API.get('/api/lab/next', { session_id: state.sessionId, task_id: taskId });
      state.labKind = 'dynasty';
      renderTask(data.task, false);
      toast(`朝代定位：请定位${data.task.target_label}`);
    } catch (err) {
      toast('朝代定位任务加载失败：' + err.message, 'err');
    }
  }

  function startNextDynasty() {
    switchTab('mission');
  }

  async function enterLab() {
    try {
      if (state.fsm === 'LAB_TASK' && state.journey && state.journey.complete && state.taskPassed) {
        await exitLab();
        return;
      }
      if (state.fsm !== 'LAB_TASK') {
        await transitionMainToLab();
      }
      state.labKind = 'silk';
      setMapMode('silk', true);
      state.globe.setJourneyMode(true, state.journey || { completed_node_ids: [], route_progress: { land: 0, sea: 0 } });
      await loadJourney();
      state.globe.setJourneyMode(true, state.journey);
      if (state.journey.complete) {
        renderJourneyComplete();
        toast('丝路已经全线通关');
      } else {
        renderTask(state.journey.next_task, false);
        toast(`第 ${state.journey.current_step} 站：${state.journey.next_task.target_label}`);
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function exitLab() {
    try {
      if (state.fsm === 'LAB_TASK') {
        await API.post(`/api/session/${state.sessionId}/transition`, { target: 'EXPLORING' });
      }
      setFSM('EXPLORING');
      setMapMode('silk', true);
      state.globe.setJourneyMode(false);
      renderJourneyPreview();
      toast('已返回自由探索，完整丝路保持显示');
    } catch (err) { toast(err.message, 'err'); }
  }

  async function restartLab() {
    const completed = state.journey ? state.journey.completed : 0;
    if (!completed) { toast('当前还没有已解锁节点，可直接开始实操'); return; }
    if (!window.confirm('从长安开始新一轮实操？当前轮次与历史成绩会保留，新轮次从 0/19 站开始。')) return;
    const btn = $('#btnRestartLab');
    btn.disabled = true;
    btn.textContent = '正在准备新一轮实操…';
    try {
      const data = await API.post('/api/lab/restart', { session_id: state.sessionId });
      state.sessionId = data.session_id;
      localStorage.setItem('zj_session_' + state.userId, state.sessionId);
      state.exam.sessionId = state.sessionId;
      state.exam.questions = [];
      state.exam.paper = null;
      state.exam.answers = {};
      state.exam.completed = false;
      localStorage.setItem('zj_exam_session_' + state.userId, state.sessionId);
      state.journey = data.journey;
      state.task = null;
      state.taskPassed = false;
      state.lastResult = null;
      state.picked = null;
      if (state.finaleOpen) closeSilkFinale();
      setFSM('EXPLORING');
      setMapMode('silk', true);
      state.globe.clearUserMarker();
      state.globe.clearTargetMarker();
      $('#hudCoord').textContent = '未选择';
      renderJourneyPreview();
      refreshUnlock();
      await enterLab();
      toast('新一轮实操已开始：从长安重新挑战');
    } catch (err) {
      toast('重做实操失败：' + err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ 重做实操任务（从长安开始新一轮）';
    }
  }

  function applyLabResponse(data) {
    const journeyWasComplete = !!(state.journey && state.journey.complete);
    const r = data.result;
    state.lastResult = r;
    $('#labResultCard').hidden = false;
    $('#labScore').textContent = r.score;
    $('#labVerdict').textContent = r.verdict;
    $('#labHint').textContent = r.next_hint;
    $('#valTime').textContent = r.year_pass ? `±${r.year_error.toFixed(1)} 年 ✓` : `差 ${r.year_error.toFixed(0)} 年`;
    $('#valSpace').textContent = r.space_pass ? `${r.angle_deg.toFixed(1)}° ✓` : `${r.angle_deg.toFixed(1)}°`;
    $('#barTime').style.width = Math.max(6, 100 - Math.min(100, r.year_error * 2)) + '%';
    $('#barTime').style.background = r.year_pass ? 'linear-gradient(90deg,#2f9fb0,#49c6d6)' : 'linear-gradient(90deg,#8a4a3c,#e06a54)';
    $('#barSpace').style.width = Math.max(4, 100 - Math.min(100, r.angle_deg * 8)) + '%';
    $('#barSpace').style.background = r.space_pass ? 'linear-gradient(90deg,#2f9fb0,#49c6d6)' : 'linear-gradient(90deg,#8a4a3c,#e06a54)';

    const ap = data.answer_point;
    if (data.assisted && Number.isFinite(ap.year)) setYearSlider(ap.year);
    state.globe.flyTo(ap.lat, ap.lon, 2.05);
    if (data.assisted) {
      state.picked = { lat: ap.lat, lon: ap.lon, node: null };
      $('#hudCoord').textContent = fmtLL(ap.lat, ap.lon);
      state.globe.clearTargetMarker();
      state.globe.setUserMarker(ap.lat, ap.lon, ap.label, 'silk');
    } else {
      state.globe.setTargetMarker(ap.lat, ap.lon, ap.label, 'silk');
    }
    state.taskPassed = !!r.passed;
    if (data.journey) {
      state.journey = data.journey;
      state.globe.setJourneyMode(true, state.journey);
      renderJourneyProgress(state.journey);
    }
    const submit = $('#btnSubmitLab');
    if (submit) submit.style.display = r.passed ? 'none' : 'block';
    const isDynasty = state.labKind === 'dynasty';
    const hint = $('#btnLabHint');
    if (hint) hint.style.display = !isDynasty && !r.passed ? 'block' : 'none';
    if (isDynasty) {
      $('#btnNextTask').style.display = r.passed ? 'block' : 'none';
      $('#btnNextTask').textContent = '返回主线 →';
      if (r.passed) $('#labHint').textContent = '本朝定位已记录，可返回主线任务或继续探索。';
    } else {
      $('#btnNextTask').style.display = r.passed && !state.journey.complete ? 'block' : 'none';
      if (r.passed && !state.journey.complete) {
        $('#btnNextTask').textContent = `下一站：${state.journey.next_task.target_label} →`;
        $('#labHint').textContent = `已点亮${ap.label}及当前路段。点击“下一站”继续，已解锁节点会保留在地图上。`;
      }
      if (r.passed && state.journey.complete) {
        renderJourneyComplete();
        $('#labHint').textContent = '19 站全部达标，陆上＋海上丝路已完整解锁！专属完结彩蛋已开启。';
        if (!journeyWasComplete) setTimeout(() => playSilkFinale(), 420);
      }
      // 敦煌节点：点击提示点亮或落点提交达标时，触发敦煌专属视频彩蛋
      if (r.passed && state.task && state.task.task_id === 'lab_node_n_dunhuang') {
        setTimeout(() => playDunhuangFinale(), 420);
      }
    }
    if (data.suspicious) toast('本次提交节奏异常，已记录留痕', 'err');
    toast(data.assisted ? `提示完成：${ap.label}已点亮` : r.passed ? '达标！得分 ' + r.score : '还差一点，看看导师的建议', r.passed ? 'ok' : 'err');
    applyUnlock(data.unlock);
    if (r.passed) loadMissions();
  }

  async function submitLab() {
    if (state.fsm !== 'LAB_TASK') { toast('先点“开始丝路实操”领取任务', 'err'); return; }
    if (!state.task) { toast('当前没有待提交的站点任务', 'err'); return; }
    if (state.taskPassed) { toast('本站已达标，请点击“下一站”继续'); return; }
    if (!state.picked) { toast('先在 3D 地球上点一个落点', 'err'); return; }
    const year = Number($('#yearSlider').value);
    try {
      const data = await API.post('/api/lab/submit', {
        session_id: state.sessionId,
        task_id: state.task.task_id,
        year: year,
        lat: state.picked.lat,
        lon: state.picked.lon,
        dwell_ms: Math.round(performance.now() - state.taskStart)
      });
      applyLabResponse(data);
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function useLabHint() {
    if (state.fsm !== 'LAB_TASK' || !state.task) { toast('请先开始丝路实操', 'err'); return; }
    if (state.taskPassed) { toast('本站已经解锁，请继续下一站'); return; }
    const btn = $('#btnLabHint');
    btn.disabled = true;
    btn.textContent = '正在自动标注并解锁…';
    try {
      const data = await API.post('/api/lab/hint', {
        session_id: state.sessionId,
        task_id: state.task.task_id,
        dwell_ms: Math.round(performance.now() - state.taskStart)
      });
      applyLabResponse(data);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '💡 提示并点亮本节点';
    }
  }

  function applyUnlock(unlock) {
    state.passedLabs = unlock.passed_labs;
    $('#labProgress').textContent = state.journey ? `已解锁 ${state.journey.completed}/${state.journey.total} 站` : `已达标 ${unlock.passed_labs} 项`;
    const btn = $('#btnToExam');
    btn.hidden = !unlock.exam_unlocked;
    $('#btnStartExam').disabled = !unlock.exam_unlocked;
    btn.textContent = '解锁测评，去做 10 道题';
  }

  async function refreshUnlock() {
    try {
      const s = await API.get('/api/session/' + state.sessionId);
      applyUnlock(s.unlock);
    } catch (e) { /* 忽略 */ }
  }

  /* ------------------------------------------------------------ 测评 */
  async function startExam() {
    try {
      if (state.exam.completed) { await restartExam(); return; }
      if (!state.exam.questions.length) {
        const examSessionId = state.exam.sessionId || state.sessionId;
        const restoring = state.fsm === 'EXAM_PK';
        const paper = await API.get('/api/exam/paper', { session_id: examSessionId });
        state.exam.sessionId = examSessionId;
        localStorage.setItem('zj_exam_session_' + state.userId, examSessionId);
        state.exam.paper = paper;
        state.exam.questions = paper.questions;
        let savedAnswers = {};
        if (restoring) {
          try { savedAnswers = JSON.parse(localStorage.getItem('zj_exam_answers_' + examSessionId) || '{}'); } catch (e) {}
        }
        state.exam.answers = savedAnswers;
        const savedStart = restoring ? Number(localStorage.getItem('zj_exam_started_' + examSessionId)) : 0;
        state.exam.startedAt = savedStart || Date.now();
        state.exam.limitSec = paper.limit_sec;
        localStorage.setItem('zj_exam_started_' + examSessionId, String(state.exam.startedAt));
        setFSM('EXAM_PK');
        renderExam();
        $('#examIntro').hidden = true;
        $('#examBody').hidden = false;
        $('#examResult').hidden = true;
        startExamTimer();
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function restartExam() {
    const oldSessionId = state.exam.sessionId || state.sessionId;
    const btn = $('#btnRestartExam');
    if (btn) { btn.disabled = true; btn.textContent = '正在生成新试卷…'; }
    try {
      const fresh = await API.post('/api/exam/restart', { session_id: oldSessionId });
      clearInterval(state.exam.timer);
      localStorage.removeItem('zj_exam_started_' + oldSessionId);
      localStorage.removeItem('zj_exam_answers_' + oldSessionId);
      state.exam.sessionId = fresh.session_id;
      state.exam.questions = [];
      state.exam.paper = null;
      state.exam.answers = {};
      state.exam.completed = false;
      localStorage.setItem('zj_exam_session_' + state.userId, fresh.session_id);
      setFSM('EXAM_PK');
      await startExam();
      toast('新一轮测评已开始，本轮包含 3 道战役研判题', 'ok');
    } catch (err) {
      toast('重新测评失败：' + err.message, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '↻ 重新测评（新试卷）'; }
    }
  }

  function startExamTimer() {
    clearInterval(state.exam.timer);
    state.exam.timer = setInterval(() => {
      const left = state.exam.limitSec - Math.floor((Date.now() - state.exam.startedAt) / 1000);
      const m = Math.max(0, Math.floor(left / 60));
      const s = Math.max(0, left % 60);
      $('#examTimer').textContent = (left < 0 ? '超时 ' : '剩余 ') + `${m}:${String(s).padStart(2, '0')}`;
    }, 500);
  }

  function renderExam() {
    const host = $('#examList');
    host.innerHTML = '';
    state.exam.questions.forEach((q, i) => {
      const card = document.createElement('div');
      card.className = 'q-card';
      const sceneChip = q.type === 'scene'
        ? '<span class="scene-chip">3D 场景题</span>' : '';
      card.innerHTML = `
        <div class="q-no">第 ${i + 1} 题 / ${state.exam.questions.length}${sceneChip}</div>
        <div class="q-stem">${escapeHtml(q.stem)}</div>
        <div class="q-opts"></div>`;
      const opts = card.querySelector('.q-opts');
      q.options.forEach((text, idx) => {
        const label = document.createElement('label');
        label.className = 'q-opt';
        label.innerHTML = `<input type="radio" name="${q.id}" value="${idx}" ${state.exam.answers[q.id] === idx ? 'checked' : ''}><span>${escapeHtml(text)}</span>`;
        label.querySelector('input').addEventListener('change', () => {
          state.exam.answers[q.id] = idx;
          localStorage.setItem('zj_exam_answers_' + (state.exam.sessionId || state.sessionId), JSON.stringify(state.exam.answers));
        });
        opts.appendChild(label);
      });
      if (q.type === 'scene' && q.scene && q.scene.polygon) {
        const btn = document.createElement('button');
        btn.className = 'ghost-btn';
        btn.style.marginTop = '8px';
        btn.textContent = '在沙盘上查看该疆域';
        btn.addEventListener('click', () => {
          state.globe.showMysteryShape(q.scene.polygon);
          toast('已高亮题干所指疆域，注意边界范围');
        });
        card.appendChild(btn);
      }
      host.appendChild(card);
    });
  }

  async function submitExam() {
    const answered = Object.keys(state.exam.answers).length;
    if (answered < state.exam.questions.length &&
        !confirm(`还有 ${state.exam.questions.length - answered} 题未作答，确定交卷？`)) return;
    try {
      const examSessionId = state.exam.sessionId || state.sessionId;
      const res = await API.post('/api/exam/submit', {
        session_id: examSessionId,
        nonce: state.exam.paper.nonce,
        answers: state.exam.answers,
        elapsed_sec: Math.round((Date.now() - state.exam.startedAt) / 1000)
      });
      clearInterval(state.exam.timer);
      localStorage.removeItem('zj_exam_started_' + examSessionId);
      localStorage.removeItem('zj_exam_answers_' + examSessionId);
      state.exam.completed = true;
      setFSM('REVIEW');
      $('#examBody').hidden = true;
      $('#examResult').hidden = false;
      $('#examScore').textContent = res.score;
      drawRadar($('#radarCanvas'), res.radar);
      renderReview(res.details);
      toast('交卷完成：后端重算 ' + res.score + ' 分', 'ok');
      refreshUnlock();
      loadMissions();
    } catch (err) {
      toast(err.message, 'err');
      if (err.code === 'DUPLICATE_NONCE') {
        clearInterval(state.exam.timer);
        $('#examBody').hidden = true;
      }
    }
  }

  async function restoreExamResult() {
    try {
      const res = await API.get('/api/exam/result/' + (state.exam.sessionId || state.sessionId));
      if (res.score === null || res.score === undefined) return;
      state.exam.completed = true;
      $('#examIntro').hidden = true;
      $('#examBody').hidden = true;
      $('#examResult').hidden = false;
      $('#examScore').textContent = res.score;
      const labels = { remembering: '史实识记', spatiotemporal: '时空定位', reaction: '抢答反应', transfer: '知识迁移', review: '复盘订正' };
      const radar = Array.isArray(res.radar) ? res.radar : Object.entries(res.radar || {}).map(([k, v]) => ({ key: k, name: labels[k] || k, value: v }));
      if (radar.length) drawRadar($('#radarCanvas'), radar);
      renderReview(res.details || []);
    } catch (e) { console.warn('复盘恢复失败', e); }
  }

  function renderReview(details) {
    const host = $('#reviewList');
    host.innerHTML = '<b style="font-size:12.5px">逐题复盘（答案与解析由后端下发）</b>';
    details.forEach((d, i) => {
      const div = document.createElement('div');
      div.className = 'review-item';
      div.innerHTML = `<b>${i + 1}. ${escapeHtml(d.stem)}</b><br>
        你的选择：${d.picked === undefined || d.picked === null ? '未作答' : d.picked + 1} ·
        正确答案：${d.answer + 1} ·
        <span class="${d.correct ? 'tag-ok' : 'tag-bad'}">${d.correct ? '正确' : '错误'}</span><br>
        ${escapeHtml(d.explain)}`;
      if (!d.correct) {
        const source = state.exam.questions.find(q => q.id === d.id);
        if (source && source.scene && source.scene.polygon) {
          const btn = document.createElement('button');
          btn.className = 'ghost-btn scene-review-btn';
          btn.textContent = '在 3D 沙盘复看此题';
          btn.addEventListener('click', () => {
            state.globe.showMysteryShape(source.scene.polygon);
            state.globe.flyTo(35, 90, 2.5);
          });
          div.appendChild(btn);
        }
      }
      host.appendChild(div);
    });
  }

  function drawRadar(canvas, radar) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h / 2 + 4, R = Math.min(w, h) * 0.34;
    ctx.clearRect(0, 0, w, h);
    const n = radar.length;
    const ang = i => -Math.PI / 2 + (i * 2 * Math.PI) / n;

    [0.25, 0.5, 0.75, 1].forEach(k => {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = cx + Math.cos(ang(i)) * R * k;
        const y = cy + Math.sin(ang(i)) * R * k;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = 'rgba(122,180,220,0.16)';
      ctx.stroke();
    });

    ctx.beginPath();
    radar.forEach((d, i) => {
      const v = Math.max(0.06, d.value / 100);
      const x = cx + Math.cos(ang(i)) * R * v;
      const y = cy + Math.sin(ang(i)) * R * v;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(73,198,214,0.22)';
    ctx.fill();
    ctx.strokeStyle = '#49c6d6';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.font = '10px sans-serif';
    radar.forEach((d, i) => {
      const x = cx + Math.cos(ang(i)) * (R + 22);
      const y = cy + Math.sin(ang(i)) * (R + 18);
      ctx.fillStyle = '#9fb8ca';
      ctx.textAlign = 'center';
      ctx.fillText(d.name, x, y);
      ctx.fillStyle = '#e8b84b';
      ctx.fillText(String(d.value), x, y + 11);
    });
  }

  /* ------------------------------------------------------------ AI 导师 */
  function appendTutorMessage(role, text) {
    const item = document.createElement('div');
    item.className = 'tutor-message ' + role;
    const label = document.createElement('span');
    label.className = 'tutor-message-role';
    label.textContent = role === 'user' ? '我' : 'AI 导师';
    const body = document.createElement('div');
    body.className = 'tutor-message-body';
    body.textContent = text;
    item.append(label, body);
    $('#tutorChat').appendChild(item);
    item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return body;
  }

  async function loadTutorStatus() {
    try {
      const s = await API.get('/api/ai/status');
      $('#tutorEngine').textContent = s.configured ? '大模型已配置 · ' + s.model : '本地课程导师 · 可配置大模型';
      $('#tutorEngine').title = s.note || '';
    } catch (e) {
      $('#tutorEngine').textContent = '本地课程导师';
    }
  }

  async function askTutor() {
    if (state.tutorBusy) return;
    const msg = $('#tutorMsg').value.trim() || '请结合我当前的地图与操作状态进行讲解。';
    state.tutorBusy = true;
    $('#btnAskTutor').disabled = true;
    $('#tutorMsg').value = '';
    appendTutorMessage('user', msg);
    const answerBody = appendTutorMessage('assistant', '正在读取地图与操作状态…');
    const speech = $('#tutorSpeech');
    speech.hidden = true;
    speech.textContent = '';
    $('#tutorTools').innerHTML = '';
    $('#tutorVerify').hidden = true;
    $('#tutorState').textContent = '思考中…';

    const snapshot = {
      user_id: state.userId,
      session_id: state.sessionId,
      pack_id: state.packId,
      state: state.fsm,
      task_id: state.task ? state.task.task_id : null,
      year: Number($('#yearSlider').value),
      lat: state.picked ? state.picked.lat : null,
      lon: state.picked ? state.picked.lon : null,
      battle_id: state.battle ? state.battle.id : null,
      message: msg,
      history: state.tutorHistory.slice(-10)
    };
    let finalAnswer = '';

    try {
      await API.sse('/api/ai/tutor', snapshot, (event, data) => {
        if (event === 'meta') {
          const exam = data.guardrail === 'exam_lock';
          $('#tutorState').textContent = exam ? '考试态·只给提示' : (data.engine === 'llm' ? '大模型回答中' : '课程导师回答中');
          $('#tutorEngine').textContent = data.engine === 'llm' ? '大模型 · ' + (data.model || '已接入') : (data.fallback ? '大模型不可用 · 已离线兜底' : '本地课程导师');
          answerBody.textContent = '';
        } else if (event === 'notice') {
          toast(data.text || '已切换本地导师');
        } else if (event === 'verification') {
          const v = $('#tutorVerify');
          v.hidden = false;
          const lab = data.lab;
          v.textContent = '【Python 验算真值】\n' + (lab
            ? `时间误差 ${lab.year_error} 年 · 角距 ${lab.angle_deg}° · ${lab.distance_km} km · 得分 ${lab.score}`
            : `当前年份归属：${data.dynasty ? data.dynasty.name : '未知'}` +
              (data.distance_note ? ` · 最近节点 ${data.distance_note.node} ${data.distance_note.km} km` : ''));
        } else if (event === 'token') {
          finalAnswer += data.text;
          answerBody.textContent = finalAnswer;
        } else if (event === 'tool') {
          const chip = document.createElement('span');
          chip.className = 'tool-chip';
          chip.textContent = '▶ ' + data.name + ' ' + JSON.stringify(data.args);
          $('#tutorTools').appendChild(chip);
          runTool(data);
        } else if (event === 'tool_rejected') {
          const chip = document.createElement('span');
          chip.className = 'tool-chip rejected';
          chip.textContent = '✕ 越权工具被拦截';
          $('#tutorTools').appendChild(chip);
        } else if (event === 'done') {
          $('#tutorState').textContent = '已完成';
        }
      });
      state.tutorHistory.push({ role: 'user', content: msg }, { role: 'assistant', content: finalAnswer });
      state.tutorHistory = state.tutorHistory.slice(-12);
    } catch (err) {
      answerBody.textContent = '本次导师调用失败：' + err.message + '。你仍可使用地图、实操与测评功能。';
      $('#tutorState').textContent = '出错';
    } finally {
      state.tutorBusy = false;
      $('#btnAskTutor').disabled = false;
    }
  }

  function runTool(call) {
    const g = state.globe;
    if (!g) return;
    const a = call.args || {};
    if (call.name === 'slide_dynasty_time') {
      setYearSlider(a.year);
    } else if (call.name === 'fly_to_historical_site') {
      g.flyTo(a.lat, a.lon, 2.15);
      g.setTargetMarker(a.lat, a.lon, a.label || '目标');
    } else if (call.name === 'highlight_territory_boundary') {
      g.highlightTerritory(a.dynasty_id);
      const d = state.sceneData.dynasties.find(x => x.id === a.dynasty_id);
      if (d) setYearSlider(d.map_year === undefined ? Math.round((d.start_year + d.end_year) / 2) : d.map_year);
    } else if (call.name === 'highlight_silkroad_route') {
      g.highlightRoute(a.route);
    } else if (call.name === 'focus_battle') {
      const b = (state.sceneData.battles || []).find(x => x.id === a.battle_id);
      if (b) {
        g.focusBattle(b);
        showBattleCard(b);
      }
    }
  }

  /* ------------------------------------------------------------ 事件绑定 */
  function bindUI() {
    $('#yearSlider').addEventListener('input', e => {
      clearInterval(window.__timelineTimer);
      window.__timelineTimer = null;
      $('#btnPlayTimeline').textContent = '▶ 自动演替';
      const year = Number(e.target.value);
      const dyn = state.globe.setYear(year);
      syncYearUI(year, dyn);
    });

    $('#btnMapMode').addEventListener('click', () => {
      setMapMode(state.mapMode === 'silk' ? 'battle' : 'silk');
    });
    $('#btnReset').addEventListener('click', () => state.globe.resetView());
    $('#btnChina').addEventListener('click', () => state.globe.flyTo(34, 104, 2.35));
    $('#btnSilk').addEventListener('click', () => {
      setMapMode('silk', true);
      state.globe.showRoutes(true);
      $('#btnRoute').classList.add('active');
      state.globe.flyTo(36, 66, 3.65);
    });
    $('#btnWorld').addEventListener('click', () => state.globe.flyTo(20, 20, 4.65));
    $('#sceneQuality').value = state.globe.quality;
    $('#sceneQuality').addEventListener('change', e => {
      state.globe.setQuality(e.target.value);
      toast(e.target.value === 'low' ? '已切换流畅模式' : '已切换高画质');
    });
    $('#btnPlayTimeline').addEventListener('click', () => {
      if (window.__timelineTimer) {
        clearInterval(window.__timelineTimer);
        window.__timelineTimer = null;
        $('#btnPlayTimeline').textContent = '▶ 自动演替';
        return;
      }
      const dynasties = state.sceneData.dynasties;
      let index = Math.max(0, dynasties.findIndex(d => state.globe.current && d.id === state.globe.current.id));
      $('#btnPlayTimeline').textContent = 'Ⅱ 暂停演替';
      const step = () => {
        const d = dynasties[index % dynasties.length];
        setYearSlider(d.map_year === undefined ? Math.round((d.start_year + d.end_year) / 2) : d.map_year);
        state.globe.flyTo(d.label[0], d.label[1], 2.65);
        index += 1;
        if (index >= dynasties.length) {
          clearInterval(window.__timelineTimer);
          window.__timelineTimer = null;
          $('#btnPlayTimeline').textContent = '↻ 重新演替';
        }
      };
      step();
      window.__timelineTimer = setInterval(step, 1800);
    });
    $('#btnRoute').addEventListener('click', e => {
      const on = !e.target.classList.contains('active');
      e.target.classList.toggle('active', on);
      state.globe.showRoutes(on);
    });
    $('#btnMarkers').addEventListener('click', e => {
      const on = !e.target.classList.contains('active');
      e.target.classList.toggle('active', on);
      state.globe.showMarkers(on);
    });
    $('#btnBattles').addEventListener('click', e => {
      const on = !e.target.classList.contains('active');
      e.target.classList.toggle('active', on);
      state.globe.showBattles(on);
      if (!on) $('#battleCard').hidden = true;
      toast(on ? '已显示本朝重大战役' : '已隐藏重大战役');
    });
    $('#battleClose').addEventListener('click', () => {
      state.battle = null;
      $('#battleCard').hidden = true;
      if (state.globe.clearBattlePlan) state.globe.clearBattlePlan();
    });
    $('#battlePlan').addEventListener('click', () => {
      if (!state.battle || !state.globe.showBattlePlan) return;
      const g = state.globe;
      if (g.battlePlanGroup && g.battlePlanGroup.visible && g.battlePlanGroup.children.length) {
        g.battlePlanOn = false;
        g.battlePlanGroup.visible = false;
        $('#battlePlan').textContent = '显示战术路线';
      } else {
        g.showBattlePlan(state.battle);
        g.flyTo(state.battle.lat, state.battle.lon, 2.05);
        $('#battlePlan').textContent = '隐藏战术路线';
      }
    });
    $('#battleAskAI').addEventListener('click', () => {
      if (!state.battle) return;
      switchTab('tutor');
      $('#tutorMsg').value = `请讲解${state.battle.name}的背景、经过、关键战法和历史影响，并结合我的地图位置说明。`;
      askTutor();
    });
    $('#battleFocus').addEventListener('click', () => {
      if (state.battle && state.battle.dynasty_id) {
        state.globe.focusDynasty(state.battle.dynasty_id);
        $('#battleCard').hidden = true;
      }
    });

    $('#btnStartLab').addEventListener('click', enterLab);
    $('#btnNextTask').addEventListener('click', () => {
      if (state.labKind === 'dynasty') startNextDynasty();
      else enterLab();
    });
    $('#btnExitLab').addEventListener('click', exitLab);
    $('#btnRestartLab').addEventListener('click', restartLab);
    $('#btnLabHint').addEventListener('click', useLabHint);
    $('#btnReplayFinale').addEventListener('click', () => playSilkFinale());
    $('#btnFinaleExit').addEventListener('click', closeSilkFinale);
    $('#btnFinalePause').addEventListener('click', toggleFinalePlayback);
    $('#btnFinaleSound').addEventListener('click', toggleFinaleSound);
    const finaleVideo = $('#finaleVideo');
    ['play', 'pause'].forEach(name => finaleVideo.addEventListener(name, () => {
      clearFinaleAutoClose();
      updateFinaleControls();
    }));
    finaleVideo.addEventListener('ended', () => {
      updateFinaleControls();
      scheduleFinaleAutoClose();
    });
    ['loadeddata', 'canplay'].forEach(name => finaleVideo.addEventListener(name, () => {
      $('#silkFinale').classList.add('ready');
      $('#finaleLoading').textContent = '正在准备彩蛋…';
    }));
    finaleVideo.addEventListener('click', toggleFinalePlayback);
    finaleVideo.addEventListener('error', () => {
      $('#finaleLoading').textContent = '视频加载失败，请刷新页面重试';
    });
    document.addEventListener('keydown', e => {
      if (!state.finaleOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSilkFinale();
      } else if (e.code === 'Space' && !e.target.closest('button,video,input,select,textarea')) {
        e.preventDefault();
        toggleFinalePlayback();
      }
    });

    // 提交按钮：复用"进入实操"卡片下的按钮？—— 单独挂在任务卡
    const submitBtn = document.createElement('button');
    submitBtn.className = 'primary';
    submitBtn.textContent = '提交我的操作';
    submitBtn.id = 'btnSubmitLab';
    submitBtn.style.marginTop = '10px';
    submitBtn.style.width = '100%';
    submitBtn.addEventListener('click', submitLab);
    submitBtn.style.display = state.fsm === 'LAB_TASK' && state.task && !state.taskPassed ? 'block' : 'none';
    $('.task-card').appendChild(submitBtn);
    $('#btnNextTask').style.display = 'none';

    $('#btnToExam').addEventListener('click', () => {
      switchTab('exam');
      startExam();
    });
    $('#btnStartExam').addEventListener('click', startExam);
    $('#btnSubmitExam').addEventListener('click', submitExam);
    $('#btnRestartExam').addEventListener('click', restartExam);
    $('#btnBackExplore').addEventListener('click', async () => {
      try {
        await API.post(`/api/session/${state.exam.sessionId || state.sessionId}/transition`, { target: 'EXPLORING' });
        setFSM('EXPLORING');
        renderJourneyPreview();
        $('#examResult').hidden = true;
        $('#examIntro').hidden = false;
        $('#examTimer').textContent = '未开始';
      } catch (err) { toast(err.message, 'err'); }
    });

    $('#btnAskTutor').addEventListener('click', askTutor);
    loadTutorStatus();
    $$('.tutor-quick button').forEach(btn => btn.addEventListener('click', () => {
      $('#tutorMsg').value = btn.dataset.question || '';
      askTutor();
    }));
    $('#btnClearTutor').addEventListener('click', () => {
      state.tutorHistory = [];
      $('#tutorChat').innerHTML = '';
      $('#tutorTools').innerHTML = '';
      $('#tutorVerify').hidden = true;
      $('#tutorState').textContent = '就绪';
      toast('已清空导师对话');
    });
    $('#tutorMsg').addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') askTutor();
    });

    $$('#tabs .tab').forEach(tab => {
      tab.addEventListener('click', () => {
        switchTab(tab.dataset.panel);
        if (window.matchMedia('(max-width: 900px)').matches) {
          setTimeout(() => {
            document.querySelector('.tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 30);
        }
      });
    });

    bindPK();
    _bindUpgrade();
  }

  /* ------------------------------------------------------------ 扩展：对比 / 贸易 / 成长 / 报告 */
  const TRADE_ROUTES = {
    land: { cities: ['长安', '敦煌', '喀什', '撒马尔罕', '巴格达', '君士坦丁堡'], target: 1600,
      prices: [[90,35,120,160], [105,45,95,135], [130,65,110,105], [180,90,155,80], [225,120,195,65], [285,155,245,100]],
      coord: {
        '长安': [34.27, 108.95], '敦煌': [40.14, 94.66], '喀什': [39.47, 75.99],
        '撒马尔罕': [39.65, 66.96], '巴格达': [33.31, 44.36], '君士坦丁堡': [41.01, 28.98]
      } },
    sea: { cities: ['泉州', '占城', '满剌加', '古里', '霍尔木兹', '亚历山大'], target: 1650,
      prices: [[85,40,110,150], [110,55,135,100], [135,70,155,75], [165,85,185,55], [210,115,225,85], [270,150,265,120]],
      coord: {
        '泉州': [24.93, 118.58], '占城': [10.94, 108.10], '满剌加': [2.20, 102.25],
        '古里': [11.26, 75.78], '霍尔木兹': [27.10, 56.45], '亚历山大': [31.20, 29.92]
      } }
  };
  const TRADE_GOODS = ['silk', 'tea', 'porcelain', 'spice'];
  const TRADE_NAMES = { silk: '丝绸', tea: '茶叶', porcelain: '瓷器', spice: '香料' };
  const trade = {
    version: 2, gold: 1000, goods: { silk: 0, tea: 0, porcelain: 0, spice: 0 },
    avgCost: { silk: 0, tea: 0, porcelain: 0, spice: 0 },
    routeKey: 'land', idx: 0, level: 1, won: false, profitableSales: 0
  };

  function _tradeRoute() { return TRADE_ROUTES[trade.routeKey]; }
  function _tradeCity() { return _tradeRoute().cities[trade.idx]; }
  function _tradeCapacity() { return 15 + (trade.level - 1) * 5; }
  function _tradeAmount() { return Object.values(trade.goods).reduce((a, b) => a + b, 0); }
  function _tradeAtEnd() { return trade.idx >= _tradeRoute().cities.length - 1; }
  function _tradeCost(risky) {
    const base = trade.routeKey === 'land' ? 40 : 50;
    const step = trade.routeKey === 'land' ? 10 : 12;
    const full = base + trade.idx * step;
    return risky ? Math.round(full * 0.35) : full;
  }
  function _tradePrice(goods, cityIdx) {
    const index = cityIdx === undefined ? trade.idx : cityIdx;
    return _tradeRoute().prices[index][TRADE_GOODS.indexOf(goods)];
  }
  function _tradeFlyToCity(name) {
    setMapMode('silk', true);
    const c = _tradeRoute().coord[name];
    if (c && state.globe) {
      state.globe.flyTo(c[0], c[1], 2.1);
      state.globe.setTargetMarker(c[0], c[1], name, 'silk');
    }
  }

  function _saveTrade() {
    localStorage.setItem('zj_trade_' + state.userId, JSON.stringify(trade));
  }

  function _renderTrade() {
    const route = _tradeRoute();
    const done = _tradeAtEnd();
    $('#tradeCity').textContent = _tradeCity();
    $('#tradeGold').textContent = trade.gold;
    TRADE_GOODS.forEach(k => {
      const id = '#g' + k.charAt(0).toUpperCase() + k.slice(1);
      $(id).textContent = trade.goods[k];
    });
    $('#tradeLevel').textContent = `商队 Lv.${trade.level} · 容量 ${_tradeAmount()}/${_tradeCapacity()}`;
    $('#tradeGoal').textContent = `通关目标：抵达${route.cities[route.cities.length - 1]}，现金 ≥ ${route.target} 金｜行程 ${trade.idx}/${route.cities.length - 1} 段｜盈利卖出 ${trade.profitableSales} 笔` +
      (trade.won ? '｜已通关' : '');
    $('#tradePrices').textContent = '本城单价：' + TRADE_GOODS.map(k => `${TRADE_NAMES[k]} ${_tradePrice(k)}`).join(' · ');
    $('#tradeRoute').value = trade.routeKey;
    if (!done) {
      const nextIdx = trade.idx + 1;
      const nextCity = route.cities[nextIdx];
      $('#tradeForecast').textContent = `商情预报 · ${nextCity}：` + TRADE_GOODS.map(k => `${TRADE_NAMES[k]} ${_tradePrice(k, nextIdx)}`).join(' · ');
      const best = TRADE_GOODS.slice().sort((a, b) => (_tradePrice(b, nextIdx) - _tradePrice(b)) - (_tradePrice(a, nextIdx) - _tradePrice(a)))[0];
      const loadedKinds = TRADE_GOODS.filter(k => trade.goods[k] > 0).length;
      $('#tradeStrategy').textContent = `本段价差参考：${TRADE_NAMES[best]}每箱 +${_tradePrice(best, nextIdx) - _tradePrice(best)}。稳妥路费 ${_tradeCost(false)} 金，无货损；近道路费 ${_tradeCost(true)} 金，但每种在载货物损失 1 箱（当前预计 ${loadedKinds} 箱）。先比较利润与成本，再装货出发。`;
    } else {
      $('#tradeForecast').textContent = `已到终点：当前现金 ${trade.gold} / ${route.target} 金。仍有货物可按本城价格卖出，再结算。`;
      $('#tradeStrategy').textContent = trade.gold >= route.target ? '现金目标已经达成，可以结算通关。' : `还差 ${route.target - trade.gold} 金；请检查库存与经营路线，本轮不自动判定通关。`;
    }
    ['#btnTravel', '#btnRiskTravel'].forEach(id => $(id).disabled = done || trade.won);
    $('#btnTravel').textContent = done ? '已到达终点' : `稳妥前往${route.cities[trade.idx + 1]}（${_tradeCost(false)}金）`;
    $('#btnRiskTravel').textContent = done ? '行程结束' : `冒险近道（${_tradeCost(true)}金 + 分类货损）`;
    const cost = 300 * trade.level;
    $('#btnTradeUpgrade').textContent = trade.level >= 3 ? '商队已满级' : `扩容至 ${_tradeCapacity() + 5} 箱（${cost} 金）`;
    $('#btnTradeUpgrade').disabled = trade.level >= 3 || done || trade.won;
    $('#btnTradeSettle').style.display = done ? 'block' : 'none';
    $('#btnTradeSettle').disabled = trade.won;
    $('#btnTradeSettle').textContent = trade.won ? '经营挑战已通关' : '结算本次贸易，检查是否通关';
    document.querySelectorAll('.trade-goods [data-goods]').forEach(btn => {
      btn.disabled = trade.won || (done && btn.dataset.action === 'buy');
    });
    _saveTrade();
  }

  function _buyTrade(goods) {
    if (trade.won || _tradeAtEnd()) { toast('本轮已结束采购，请结算或重新开始'); return; }
    const price = _tradePrice(goods);
    if (_tradeAmount() >= _tradeCapacity()) { toast('仓位已满：请卖出部分货物或权衡是否扩容', 'err'); return; }
    if (trade.gold < price) { toast('现金不足：高价货会挤占路费，请调整组合', 'err'); return; }
    const oldCount = trade.goods[goods];
    trade.avgCost[goods] = Math.round((trade.avgCost[goods] * oldCount + price) / (oldCount + 1));
    trade.gold -= price;
    trade.goods[goods] += 1;
    $('#tradeEvent').textContent = `买入${TRADE_NAMES[goods]} 1箱，均价 ${trade.avgCost[goods]} 金。出发前请对比下一城报价与本段成本。`;
    _renderTrade();
  }

  function _sellTrade(goods) {
    if (trade.goods[goods] <= 0 || trade.won) { toast('没有可卖出的该种货物', 'err'); return; }
    const price = _tradePrice(goods);
    const gain = price - trade.avgCost[goods];
    trade.gold += price;
    trade.goods[goods] -= 1;
    if (gain > 0) trade.profitableSales += 1;
    if (trade.goods[goods] === 0) trade.avgCost[goods] = 0;
    $('#tradeEvent').textContent = `卖出${TRADE_NAMES[goods]} 1箱，成交价 ${price} 金，单箱${gain >= 0 ? '盈利' : '亏损'} ${Math.abs(gain)} 金。`;
    _renderTrade();
  }

  function _travelTrade(risky) {
    if (trade.won || _tradeAtEnd()) return;
    const amount = _tradeAmount();
    if (!amount) { toast('至少携带 1 箱货物才能出发；先研究价差再进货', 'err'); return; }
    const cost = _tradeCost(risky);
    if (trade.gold < cost) { toast(`路费还差 ${cost - trade.gold} 金，请卖出部分货物或调整经营方案`, 'err'); return; }
    const from = _tradeCity();
    const losses = [];
    trade.gold -= cost;
    if (risky) {
      TRADE_GOODS.forEach(k => {
        if (trade.goods[k] > 0) {
          trade.goods[k] -= 1;
          losses.push(`${TRADE_NAMES[k]}1箱`);
          if (trade.goods[k] === 0) trade.avgCost[k] = 0;
        }
      });
    }
    trade.idx += 1;
    $('#tradeEvent').textContent = risky
      ? `近道抵达${_tradeCity()}：节省路费，但损失${losses.join('、') || '无货物'}。请重新评估库存和售价。`
      : `稳妥抵达${_tradeCity()}：支付 ${cost} 金路费，货物完整保留。对照买入均价决定是否出售。`;
    _renderTrade();
    _tradeFlyToCity(_tradeCity());
    toast(`已从${from}抵达${_tradeCity()}`);
  }

  function _upgradeTrade() {
    const cost = 300 * trade.level;
    if (trade.level >= 3 || _tradeAtEnd() || trade.won) return;
    if (trade.gold < cost) { toast('扩容资金不足，先完成一笔低买高卖', 'err'); return; }
    trade.gold -= cost;
    trade.level += 1;
    $('#tradeEvent').textContent = `商队扩容完成：容量增加 5 箱，但消耗 ${cost} 金。扩容能否回本，取决于后续价差与剩余行程。`;
    _renderTrade();
  }

  function _settleTrade() {
    if (!_tradeAtEnd() || trade.won) return;
    const target = _tradeRoute().target;
    if (trade.gold >= target) {
      trade.won = true;
      $('#tradeEvent').textContent = `通关！你带着 ${trade.gold} 金完成贸易，净增 ${trade.gold - 1000} 金，并完成 ${trade.profitableSales} 笔盈利卖出。`;
      API.post('/api/upgrade/badge', { user_id: state.userId, badge_id: 'trade_rich' }).catch(() => {});
      toast('丝路贸易经营挑战通关', 'ok');
      loadMissions();
    } else {
      $('#tradeEvent').textContent = `暂未通关：现金 ${trade.gold}/${target}，还差 ${target - trade.gold} 金。可卖出剩余库存，或重新开始并尝试不同货物与路线。`;
      toast('现金目标尚未达成', 'err');
    }
    _renderTrade();
  }

  function _resetTrade() {
    trade.version = 2;
    trade.gold = 1000;
    trade.goods = { silk: 0, tea: 0, porcelain: 0, spice: 0 };
    trade.avgCost = { silk: 0, tea: 0, porcelain: 0, spice: 0 };
    trade.idx = 0;
    trade.level = 1;
    trade.routeKey = $('#tradeRoute').value;
    trade.won = false;
    trade.profitableSales = 0;
    $('#tradeEvent').textContent = '新商队本金 1000 金。先读商情预报，再决定买什么、买多少、走稳妥路线还是近道。';
    _renderTrade();
    _tradeFlyToCity(_tradeCity());
  }

  function _bindUpgrade() {
    $('#btnCompare').addEventListener('click', () => {
      const r = state.globe.compareDynasties($('#compareA').value, $('#compareB').value);
      $('#compareResult').innerHTML =
        `<p><span style="color:#3388ff;">■ ${r.a}</span> 与 <span style="color:#ff6633;">■ ${r.b}</span> 轮廓叠加显示，重叠区为两朝共有疆域。</p>`;
    });
    $('#btnCompareClear').addEventListener('click', () => {
      state.globe.clearCompare(); $('#compareResult').textContent = '已清除叠加轮廓。';
    });
    $('#btnShareScene').addEventListener('click', async () => {
      const url = new URL(location.href);
      url.search = '';
      url.searchParams.set('year', $('#yearSlider').value);
      if (state.picked) {
        url.searchParams.set('lat', state.picked.lat.toFixed(4));
        url.searchParams.set('lon', state.picked.lon.toFixed(4));
      }
      try { await navigator.clipboard.writeText(url.toString()); toast('场景链接已复制'); }
      catch (e) { prompt('复制以下场景链接', url.toString()); }
    });

    $('#btnLoadMission').addEventListener('click', () => loadMissions());
    $('#btnReplayMissionFinale').addEventListener('click', () => playMissionFinale());
    $('#btnResetPk').addEventListener('click', async () => {
      try {
        await API.post('/api/upgrade/pk-reset', { user_id: state.userId });
        toast('已清空本账号 PK 数据，同场竞技归零', 'ok');
        await loadMissions();
      } catch (e) { toast('清空失败：' + e.message, 'err'); }
    });

    document.querySelectorAll('.trade-goods [data-goods]').forEach(btn => {
      btn.addEventListener('click', () => btn.dataset.action === 'buy' ? _buyTrade(btn.dataset.goods) : _sellTrade(btn.dataset.goods));
    });
    $('#btnTravel').addEventListener('click', () => _travelTrade(false));
    $('#btnRiskTravel').addEventListener('click', () => _travelTrade(true));
    $('#btnTradeUpgrade').addEventListener('click', _upgradeTrade);
    $('#btnTradeSettle').addEventListener('click', _settleTrade);
    $('#btnTradeReset').addEventListener('click', _resetTrade);
    $('#tradeRoute').addEventListener('change', _resetTrade);
    try {
      const saved = JSON.parse(localStorage.getItem('zj_trade_' + state.userId) || 'null');
      if (saved && saved.version === 2 && TRADE_ROUTES[saved.routeKey]) {
        Object.assign(trade, saved);
        trade.goods = Object.assign({ silk: 0, tea: 0, porcelain: 0, spice: 0 }, saved.goods);
        trade.avgCost = Object.assign({ silk: 0, tea: 0, porcelain: 0, spice: 0 }, saved.avgCost);
        trade.idx = Math.max(0, Math.min(TRADE_ROUTES[trade.routeKey].cities.length - 1, Number(saved.idx) || 0));
        trade.level = Math.max(1, Math.min(3, Number(saved.level) || 1));
        trade.gold = Math.max(0, Number(saved.gold) || 0);
        trade.won = saved.won === true;
        trade.profitableSales = Math.max(0, Number(saved.profitableSales) || 0);
      }
    } catch (e) {}
    _renderTrade();

    $('#btnLoadWrong').addEventListener('click', loadWrongBook);
    $('#btnPracticeWrong').addEventListener('click', submitWrongPractice);
  }

  let wrongPracticeQuestions = [];
  let wrongPracticeAnswers = {};

  async function loadWrongBook() {
    const host = $('#wrongBook');
    try {
      const data = await API.get('/api/review/wrong/' + encodeURIComponent(state.userId));
      wrongPracticeQuestions = data.questions || [];
      wrongPracticeAnswers = {};
      $('#wrongTotal').textContent = data.total + ' 题';
      $('#wrongPracticeResult').textContent = '';
      if (!wrongPracticeQuestions.length) {
        host.innerHTML = '<p class="hint">错题本已清空，保持得不错。</p>';
        $('#btnPracticeWrong').disabled = true;
        return;
      }
      $('#btnPracticeWrong').disabled = false;
      host.innerHTML = '';
      wrongPracticeQuestions.forEach((q, i) => {
        const card = document.createElement('div');
        card.className = 'wrong-question';
        card.innerHTML = `<b>${i + 1}. ${escapeHtml(q.stem)}</b><div class="wrong-options"></div>`;
        const opts = card.querySelector('.wrong-options');
        q.options.forEach((text, idx) => {
          const label = document.createElement('label');
          label.innerHTML = `<input type="radio" name="wrong_${q.id}" value="${idx}"> ${escapeHtml(text)}`;
          label.querySelector('input').addEventListener('change', () => { wrongPracticeAnswers[q.id] = idx; });
          opts.appendChild(label);
        });
        if (q.scene && q.scene.polygon) {
          const btn = document.createElement('button');
          btn.className = 'ghost-btn scene-review-btn';
          btn.textContent = '查看 3D 场景复盘';
          btn.addEventListener('click', () => {
            state.globe.showMysteryShape(q.scene.polygon);
            state.globe.flyTo(35, 90, 2.5);
            toast('已切换到该错题的 3D 场景');
          });
          card.appendChild(btn);
        }
        host.appendChild(card);
      });
    } catch (e) {
      host.textContent = '错题本加载失败：' + e.message;
    }
  }

  async function submitWrongPractice() {
    if (!Object.keys(wrongPracticeAnswers).length) { toast('请先完成至少一道错题', 'err'); return; }
    try {
      const res = await API.post('/api/review/practice', {
        user_id: state.userId, answers: wrongPracticeAnswers
      });
      await loadWrongBook();
      $('#wrongPracticeResult').innerHTML = `<b>本次订正 ${res.score} 分</b> · 已移出 ${res.resolved.length} 题，剩余 ${res.total} 题<br>` +
        res.details.map(d => `${escapeHtml(d.stem)}：${d.correct ? '已订正' : '仍需巩固'}。${escapeHtml(d.explain)}`).join('<br>');
    } catch (e) { toast(e.message, 'err'); }
  }

  async function loadProfile() {
    loadWrongBook();
    try {
      const [data, missionData] = await Promise.all([API.profile(state.userId), API.missions(state.userId)]);
      let radar = data.radar;
      if (radar && !Array.isArray(radar)) {
        const labels = {
          remembering: '史实识记', spatiotemporal: '时空定位', reaction: '抢答反应',
          transfer: '知识迁移', review: '复盘订正'
        };
        radar = Object.entries(radar).map(([k, v]) => ({ key: k, name: labels[k] || k, value: v }));
      }
      if (radar) drawRadar($('#profileRadar'), radar);
      const stats = missionData.stats || {};
      $('#profileDynasty').textContent = `${stats.dynasty_done || 0} / ${missionData.dynasty_total || 7}`;
      $('#profileSilk').textContent = `${stats.silk_done || 0} / ${missionData.node_total || 19}`;
      $('#profileBattle').textContent = `${Math.min(stats.battle_correct || 0, 3)} / 3`;
      $('#profilePk').textContent = stats.pk_wins || 0;
      $('#profileMissionCount').textContent = `主线 ${stats.mission_done || 0} / ${stats.mission_total || 6}`;
      $('#profileNext').textContent = missionData.next_mission
        ? `下一目标：${missionData.next_mission.title}｜${missionData.next_mission.desc}`
        : '主线已全部完成，可继续挑战更高测评分数与 PK 战绩。';
      const unlockedCount = data.badges.filter(b => b.unlocked).length;
      $('#profileBadgeCount').textContent = `${unlockedCount} / ${data.badges.length}`;
      const wall = $('#badgeWall');
      wall.innerHTML = data.badges.map(b => `
        <div class="badge-card ${b.unlocked ? '' : 'locked'}">
          <div class="badge-icon">${b.icon}</div>
          <div class="badge-name">${b.name}</div>
          <div class="badge-desc">${b.desc}</div>
          <div class="badge-time">${b.unlock_time || '待解锁'}</div>
        </div>`).join('');
    } catch (e) {
      $('#badgeWall').textContent = '成长数据暂不可用';
      $('#profileNext').textContent = '成长数据加载失败，请稍后刷新重试。';
    }
  }

  function switchTab(name) {
    $$('#tabs .tab').forEach(t => t.classList.toggle('active', t.dataset.panel === name));
    $$('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + name));
    if (name === 'profile') loadProfile();
    if (name === 'mission') loadMissions();
    if (name === 'trade') setMapMode('silk', true);
  }

  /* ------------------------------------------------------------ 主线任务联动 */
  async function loadMissions() {
    try {
      const data = await API.missions(state.userId);
      const host = $('#missionList');
      $('#missionSummary').textContent = `${data.stats?.mission_done || 0} / ${data.stats?.mission_total || 6} 已完成`;
      const allDone = data.stats && data.stats.mission_total > 0 && data.stats.mission_done >= data.stats.mission_total;
      const replayBtn = $('#btnReplayMissionFinale');
      if (replayBtn) replayBtn.hidden = !allDone;
      const resetPkBtn = $('#btnResetPk');
      if (resetPkBtn) resetPkBtn.hidden = !state.fresh;
      // 主线全部完成的“瞬间”直接播放通关彩蛋（无需再点主线标签）；仅在本会话内从未完成→完成时触发
      const wasAll = state._missionAllDone === true;
      state._missionAllDone = !!allDone;
      if (allDone && !wasAll) setTimeout(() => playMissionFinale(), 500);
      host.innerHTML = (data.missions || []).map(m => {
        const pct = Math.round((m.progress / m.target) * 100);
        return `<div class="mission-card ${m.done ? 'done' : ''}">
          <div class="m-icon">${m.icon}</div>
          <div class="m-body">
            <div class="m-title">${escapeHtml(m.title)} ${m.done ? '<span class="m-tag">已完成</span>' : ''}</div>
            <div class="m-desc">${escapeHtml(m.desc)}</div>
            <div class="m-bar"><i style="width:${pct}%"></i></div>
            <div class="m-prog">${m.progress} / ${m.target}</div>
          </div>
          <button class="ghost-btn mission-action" data-action="${escapeHtml(m.action || '')}" data-task-id="${escapeHtml(m.task_id || '')}">${escapeHtml(m.action_text || '去完成')}</button>
        </div>`;
      }).join('');
      host.querySelectorAll('.mission-action').forEach(btn => btn.addEventListener('click', async () => {
        const action = btn.dataset.action;
        if (action === 'dynasty') {
          await startDynastyTask(btn.dataset.taskId || 'lab_time_qin');
        } else if (action === 'silk') {
          switchTab('lab');
          setMapMode('silk', true);
        } else if (action === 'battle') {
          switchTab('exam');
          if (state.exam.completed) await restartExam();
          else await startExam();
        } else if (action === 'trade') {
          switchTab('trade');
        } else if (action === 'pk') {
          switchTab('pk');
        }
      }));
      return data;
    } catch (e) {
      $('#missionList').textContent = '任务进度暂不可用';
      return null;
    }
  }

  /* ------------------------------------------------------------ PK 接线 */
  function bindPK() {
    let mode = '1v1';
    $('#roomCode').value = 'H' + Math.random().toString(36).slice(2, 6).toUpperCase();

    const syncStartBtn = () => {
      const btn = $('#btnStartClass');
      btn.hidden = mode !== 'class';
    };
    syncStartBtn();

    $$('#pkMode button').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('#pkMode button').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        mode = btn.dataset.mode;
        syncStartBtn();
      });
    });

    const connect = (code) => {
      if (state.pk) state.pk.close();
      state.pk = new PKClient({
        onStatus: text => { $('#pkStatus').textContent = text; },
        onMember: count => { $('#pkMember').textContent = count; },
        onStart: () => { $('#btnStartClass').hidden = true; $('#btnPkAgain').hidden = true; },
        onQuestion: msg => renderPKQuestion(msg),
        onAnswerResult: msg => renderPKOwnResult(msg),
        onAnswered: msg => renderPKAnswered(msg),
        onReveal: msg => renderPKReveal(msg),
        onBoard: list => renderPKBroad(list),
        onFinished: msg => renderPKFinished(msg),
        onRestart: () => { $('#btnPkAgain').hidden = true; $('#pkMyResult').textContent = ''; },
        onIntegrity: msg => toast(msg.message, 'err'),
        onCustomAdded: msg => toast(`已加入自定义题，当前 ${msg.count} 道`),
        onGhost: msg => {
          $('#pkGhostNote').hidden = false;
          toast('3 秒未匹配到真人，已启用幽灵对手（本局不计入同场竞技）', 'err');
        },
        onGhostRemoved: msg => {
          $('#pkGhostNote').hidden = true;
          toast('已匹配到真人对手：幽灵退场，其分数不计入本场', 'ok');
        },
        onTeacherSync: msg => applyTeacherSync(msg),
        onError: msg => toast(msg, 'err')
      });
      state.pk.connect(code, state.nickname, mode, state.userId);
      sessionStorage.setItem('zj_pk_active', JSON.stringify({ room: code, mode }));
      $('#pkGhostNote').hidden = true;
      $('#pkOptions').innerHTML = '';
      $('#pkStem').textContent = mode === 'class' ? '课堂已就绪，等待老师开始答题' : '等待对手…';
      $('#pkRound').textContent = '匹配中';
      syncStartBtn();
    };

    window.__restorePK = saved => {
      if (!saved || !saved.room) return;
      mode = saved.mode === 'class' ? 'class' : '1v1';
      $('#roomCode').value = saved.room;
      $$('#pkMode button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
      syncStartBtn();
      connect(saved.room);
    };

    $('#btnStartClass').addEventListener('click', () => {
      if (state.pk) {
        const value = $('#pkFilter').value;
        state.pk.startClass(value === 'scene' ? { kind: 'scene' } :
          (value === 'all' ? {} : { dimension: value }));
      }
    });
    $('#btnPkAgain').addEventListener('click', () => {
      if (state.pk && state.pk.restart()) {
        $('#btnPkAgain').hidden = true;
        $('#pkStem').textContent = '准备再来一局…';
      }
    });
    $('#btnAddQuestion').addEventListener('click', () => {
      const payload = {
        stem: $('#cqStem').value.trim(),
        options: [$('#cqA').value.trim(), $('#cqB').value.trim(), $('#cqC').value.trim(), $('#cqD').value.trim()],
        answer: Number($('#cqAnswer').value),
        explain: $('#cqExplain').value.trim()
      };
      if (!payload.stem || payload.options.some(x => !x)) { toast('请填完整题干和四个选项', 'err'); return; }
      if (state.pk && state.pk.addQuestion(payload)) {
        ['#cqStem', '#cqA', '#cqB', '#cqC', '#cqD', '#cqExplain'].forEach(id => $(id).value = '');
      } else toast('请先加入课堂房间再添加题目', 'err');
    });

    $('#btnQuick').addEventListener('click', () => {
      const code = 'Q' + Math.random().toString(36).slice(2, 7).toUpperCase();
      $('#roomCode').value = code;
      connect(code);
    });
    $('#btnJoinRoom').addEventListener('click', () => {
      const code = ($('#roomCode').value || '').trim().toUpperCase();
      if (!code) { toast('先填房间码', 'err'); return; }
      connect(code);
    });
    $('#btnCopyCode').addEventListener('click', () => {
      const code = ($('#roomCode').value || '').trim().toUpperCase();
      if (!code) { toast('先点快速匹配或填房号', 'err'); return; }
      const done = () => toast('房号已复制：' + code);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(done).catch(() => toast('房号：' + code));
      } else { toast('房号：' + code); }
    });

    $('#btnSyncDynasty').addEventListener('click', () => {
      const id = $('#syncDynasty').value;
      const d = state.sceneData.dynasties.find(x => x.id === id);
      if (!d) return;
      if (state.pk) state.pk.syncTo({ dynasty: id, lat: d.capital.lat, lon: d.capital.lon, label: d.capital.name });
      applyTeacherSync({ dynasty: id });
      toast(`已把「${d.full_name}」投屏到本房间沙盘`);
    });
    $('#btnSyncPick').addEventListener('click', () => {
      if (!state.picked) { toast('先在沙盘上点一个落点', 'err'); return; }
      if (state.pk) state.pk.syncTo({ lat: state.picked.lat, lon: state.picked.lon, label: '我的落点' });
      applyTeacherSync({ lat: state.picked.lat, lon: state.picked.lon, label: '我的落点' });
      toast('落点已同步到房间');
    });

    if (!window.__integrityBound) {
      window.__integrityBound = true;
      let lastIntegrityAt = 0;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden || !state.pk || !state.pk.ws || state.pk.ws.readyState !== 1) return;
        const now = Date.now();
        if (now - lastIntegrityAt < 3000) return;
        lastIntegrityAt = now;
        state.pk.integrity('tab_hidden');
      });
    }
  }

  function applyTeacherSync(msg) {
    const g = state.globe;
    if (!g) return;
    if (msg.dynasty) {
      g.focusDynasty(msg.dynasty);
    } else if (typeof msg.lat === 'number' && typeof msg.lon === 'number') {
      g.flyTo(msg.lat, msg.lon, 2.2);
      if (msg.label) g.setTargetMarker(msg.lat, msg.lon, msg.label);
    }
  }

  let pkAnswered = false;
  function renderPKQuestion(msg) {
    pkAnswered = false;
    const q = msg.question;
    $('#pkRound').textContent = `第 ${msg.index + 1} / ${msg.total} 题`;
    $('#pkStem').textContent = q.stem;
    $('#pkOptions').innerHTML = '';
    $('#pkMyResult').textContent = '';
    $('#pkMyResult').className = 'pk-my-result';
    $('#btnPkAgain').hidden = true;
    if (q.scene && q.scene.polygon) state.globe.showMysteryShape(q.scene.polygon);
    q.options.forEach((text, idx) => {
      const btn = document.createElement('button');
      btn.className = 'pk-opt';
      btn.textContent = `${'ABCD'[idx]}. ${text}`;
      btn.addEventListener('click', () => {
        if (pkAnswered) return;
        pkAnswered = true;
        btn.classList.add('picked');
        $$('#pkOptions .pk-opt').forEach(b => b.disabled = true);
        state.pk.answer(idx);
      });
      $('#pkOptions').appendChild(btn);
    });
    const totalMs = msg.limit_ms || 15000;
    const startedAt = performance.now();
    clearInterval(window.__pkTimer);
    $('#pkTimerBar').style.width = '100%';
    $('#pkTimerBar').classList.remove('urgent');
    window.__pkTimer = setInterval(() => {
      const leftMs = Math.max(0, totalMs - (performance.now() - startedAt));
      const left = Math.ceil(leftMs / 1000);
      $('#pkCountdown').textContent = left + 's';
      $('#pkTimerBar').style.width = (leftMs / totalMs * 100) + '%';
      $('#pkTimerBar').classList.toggle('urgent', leftMs <= 3000);
      if (leftMs <= 0) clearInterval(window.__pkTimer);
    }, 100);
  }

  function renderPKOwnResult(msg) {
    const host = $('#pkMyResult');
    host.textContent = msg.correct ? `回答正确 +${msg.points} 分 · 连击 ×${msg.combo}` : '回答错误 · 连击中断';
    host.className = 'pk-my-result show ' + (msg.correct ? 'ok' : 'bad');
    const picked = $('#pkOptions .pk-opt.picked');
    if (picked) picked.classList.add(msg.correct ? 'correct' : 'wrong');
    if (msg.correct && navigator.vibrate) navigator.vibrate(30);
  }

  function renderPKAnswered(msg) {
    if (msg.is_ghost) {
      toast('幽灵对手已抢答，得分 ' + msg.points, 'err');
    }
  }

  function renderPKReveal(msg) {
    clearInterval(window.__pkTimer);
    $('#pkCountdown').textContent = '揭晓';
    $('#pkTimerBar').style.width = '0%';
    $$('#pkOptions .pk-opt').forEach((btn, idx) => {
      btn.disabled = true;
      if (idx === msg.answer) btn.classList.add('correct');
      else if (btn.classList.contains('picked')) btn.classList.add('wrong');
    });
    if (msg.explain) $('#pkMyResult').textContent = '解析：' + msg.explain;
    renderPKBroad(msg.leaderboard);
  }

  function renderPKBroad(list) {
    const host = $('#pkBoard');
    host.innerHTML = '';
    (list || []).forEach((p, i) => {
      const li = document.createElement('li');
      li.className = (p.pid === (state.pk && state.pk.pid) ? 'me ' : '') + (p.is_ghost ? 'ghost' : '');
      li.innerHTML = `<span class="rank">${i + 1}</span><span class="nm">${escapeHtml(p.nickname)}</span>
                      <span class="sc">${p.score}</span>`;
      host.appendChild(li);
    });
  }

  function renderPKFinished(msg) {
    clearInterval(window.__pkTimer);
    const win = msg.leaderboard[0];
    $('#pkStatus').textContent = '已结束';
    $('#pkRound').textContent = '本场结束';
    $('#pkCountdown').textContent = '—';
    $('#pkTimerBar').style.width = '0%';
    const me = msg.leaderboard.find(p => p.pid === (state.pk && state.pk.pid));
    $('#pkStem').textContent = `冠军：${win ? win.nickname : '—'}（${win ? win.score : 0} 分）` +
      (msg.ghost_used ? ' · 幽灵兜底局（不计入同场竞技）' : ' · 真人对局（计入同场竞技）');
    $('#pkMyResult').className = 'pk-my-result show ok';
    const pkCredit = (!msg.ghost_used && me && win) ? (me.pid === win.pid ? ' · 同场竞技已完成' : ' · 同场竞技未达成（需取胜）') : '';
    $('#pkMyResult').textContent = (me ? `我的成绩：${me.score} 分 · 答对 ${me.correct} 题 · 切屏记录 ${me.integrity_count || 0} 次` : '对局已结束') + pkCredit;
    renderPKBroad(msg.leaderboard);
    $('#btnPkAgain').hidden = false;
    toast('PK 结束：' + (win ? win.nickname : '—') + ' 获胜', 'ok');
    loadMissions();
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  window.__app = state;
  document.addEventListener('DOMContentLoaded', boot);
})();
