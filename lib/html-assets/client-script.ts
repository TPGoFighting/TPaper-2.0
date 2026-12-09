const SCRIPT_TEMPLATE = String.raw`    const el = id => document.getElementById(id);
    const paperData = JSON.parse(el('tpaper-data').textContent);
    const questions = paperData.questions;
    const maxScore = Math.max(0, paperData.totalPoints - questions.reduce(
      (points, q) => points + (q.answerUnconfirmed ? Number(q.points) : 0), 0
    ));
    const byId = new Map(questions.map(q => [Number(q.id), q]));
    const indexById = new Map(questions.map((q, idx) => [Number(q.id), idx]));
    const cards = questions.map(q => el('card-' + q.id));
    const allIndices = cards.map((_, index) => index);
    const jumps = questions.map(q => el('jump-' + q.id));
    const mobile = matchMedia('(max-width: 768px)');
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const gradingEndpoint = __TP_GRADING_ENDPOINT__;
    const parentOrigin = __TP_PARENT_ORIGIN__;
    const emoji = __TP_EMOJI__;
    const markdownCode = __TP_MARKDOWN_CODE__;
    const useViewerBridge = __TP_USE_VIEWER_BRIDGE__ && window.parent !== window;
    const storageKey = 'tpaper:answers:v1:' + paperData.id;
    const REVIEW_DELAY_MS = 3 * 86400 * 1000;
    const MAX_HISTORY = 50;
    const TYPE_ORDER = ['single-choice', 'multiple-choice', 'fill-blank', 'long-answer'];
    const TYPE_LABELS = {
      'single-choice': '单选题',
      'multiple-choice': '多选题',
      'fill-blank': '填空题',
      'long-answer': '解答题'
    };
    const drawer = el('questionDrawer');
    const workspace = el('workspace');
    const questionArea = el('questionArea');
    let state = {
      mode: 'practice'__TP_LANG_INIT__,
      practice: {},
      exam: {},
      drafts: {},
      stars: [],
      wrong: [],
      guessed: [],
      resolvedWrong: [],
      reviewDueAt: 0,
      history: [],
      startedAt: 0,
      result: null
    };
    let mode = 'practice';
    let activeIndex = 0;
    let reviewQueue = null;
    let drawerOpener = null;
    let grading = false;
    const practiceGrades = new Map();
    let locallyEdited = false;
    let practiceStartedAt = 0;
    let lastPracticeSig = '';
    let activeReportIndex = -1;
    let diagnoseBusy = false;
    let mockAbort = null;
    let toastTimer = null;
    const examDuration = Math.max(0, Number(paperData.durationMinutes) * 60 || 0);

    function roundScore(value) {
      return Math.round((Number(value) || 0) * 10) / 10;
    }

    function cleanIntList(raw) {
      if (!Array.isArray(raw)) return [];
      const set = new Set();
      for (const item of raw) {
        const n = Number(item);
        if (Number.isInteger(n) && n > 0) set.add(n);
      }
      return [...set].sort((a, b) => a - b);
    }

    function normalizeState() {
      state.practice = state.practice && typeof state.practice === 'object' ? state.practice : {};
      state.exam = state.exam && typeof state.exam === 'object' ? state.exam : {};
      state.drafts = state.drafts && typeof state.drafts === 'object' ? state.drafts : {};
      state.stars = cleanIntList(state.stars);
      state.wrong = cleanIntList(state.wrong).filter(id => !byId.get(id)?.answerUnconfirmed);
      const wrongSet = new Set(state.wrong);
      state.guessed = cleanIntList(state.guessed);
      state.resolvedWrong = cleanIntList(state.resolvedWrong).filter(id => !wrongSet.has(id));
      state.reviewDueAt = state.wrong.length > 0 && Number.isFinite(Number(state.reviewDueAt)) && Number(state.reviewDueAt) > 0
        ? Math.floor(Number(state.reviewDueAt))
        : 0;
      state.history = Array.isArray(state.history)
        ? state.history
            .filter(item => item && typeof item === 'object' && typeof item.date === 'string' && Number.isFinite(Number(item.score)) && Number.isFinite(Number(item.total)))
            .slice(-MAX_HISTORY)
        : [];
    }

    function detectWrongOnlyParam() {
      try {
        if (new URLSearchParams(window.location.search).get('wrongOnly') === '1') return true;
      } catch {}
      try {
        if (window.parent !== window && new URLSearchParams(window.parent.location.search).get('wrongOnly') === '1') return true;
      } catch {}
      return false;
    }
    let pendingWrongOnly = detectWrongOnlyParam();

    function applyPendingWrongOnly() {
      if (!pendingWrongOnly || !state.wrong.length) return false;
      pendingWrongOnly = false;
      mode = 'practice';
      state.mode = 'practice';
      reviewQueue = wrongIndices();
      activeIndex = reviewQueue[0] ?? 0;
      document.body.classList.add('in-question');
      refresh();
      return true;
    }

    function resolveApiUrl(path) {
      if (typeof gradingEndpoint === 'string' && /^https?:\/\//i.test(gradingEndpoint)) {
        try { return new URL(path, gradingEndpoint).href; } catch {}
      }
      if (typeof parentOrigin === 'string' && /^https?:\/\//i.test(parentOrigin)) {
        try { return new URL(path, parentOrigin).href; } catch {}
      }
      if (window.location && /^https?:$/i.test(window.location.protocol)) {
        try { return new URL(path, window.location.origin).href; } catch {}
      }
      return '';
    }

    function offlineNotice(featureName) {
      if (window.location.protocol === 'file:') {
        return '当前为离线单文件模式，暂无法调用' + featureName;
      }
      return '当前预览容器暂未开放直连接口，请前往「学习记录」或独立页使用' + featureName;
    }

    function showToast(text) {
      if (!toastEl) return;
      toastEl.textContent = text;
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
    }

__TP_BILINGUAL_SET_LANG__    function restore(saved) {
      if (!saved || locallyEdited) return;
      try {
        const stored = JSON.parse(saved);
        state = { ...state, ...stored };
        normalizeState();
        mode = state.mode === 'exam' ? 'exam' : 'practice';
__TP_BILINGUAL_RESTORE_LANG__      } catch {}
      if (!applyPendingWrongOnly()) refresh();
    }

    function notifyParent(type, data = {}) {
      if (window.parent !== window) window.parent.postMessage({ type, ...data }, parentOrigin || '*');
    }

    function save() {
      locallyEdited = true;
      normalizeState();
      const payload = { ...state };
      if (!payload.reviewDueAt) delete payload.reviewDueAt;
      const value = JSON.stringify(payload);
      if (useViewerBridge) {
        notifyParent('TPAPER_SAVE_STATE', { value });
      } else {
        try { localStorage.setItem(storageKey, value); } catch {}
      }
    }

    const pendingGrades = new Map();
    const pendingApiCalls = new Map();
    let nextGradeId = 0;
    if (useViewerBridge) {
      window.addEventListener('message', event => {
        if (event.source !== window.parent || (parentOrigin && event.origin !== parentOrigin)) return;
        if (event.data?.type === 'TPAPER_RESTORE_STATE') {
          if (event.data.wrongOnly === true) pendingWrongOnly = true;
          restore(event.data.value);
        }
        if (event.data?.type === 'TPAPER_SET_WRONG_ONLY' && event.data.enabled) {
          pendingWrongOnly = true;
          applyPendingWrongOnly();
        }
        if (event.data?.type === 'TPAPER_GRADE_RESULT') pendingGrades.get(event.data.id)?.(event.data.result);
        if (event.data?.type === 'TPAPER_API_RESULT') pendingApiCalls.get(event.data.id)?.(event.data);
      });
    }

    function callApiViaViewer(action, payload, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
        const id = ++nextGradeId;
        const onAbort = () => {
          clearTimeout(timeout);
          pendingApiCalls.delete(id);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const timeout = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          pendingApiCalls.delete(id);
          reject(new Error('服务暂时不可用，请稍后重试'));
        }, 45000);
        signal?.addEventListener('abort', onAbort, { once: true });
        pendingApiCalls.set(id, result => {
          clearTimeout(timeout);
          signal?.removeEventListener('abort', onAbort);
          pendingApiCalls.delete(id);
          resolve({ ok: Boolean(result?.ok), status: Number(result?.status) || 0, data: result?.data ?? null });
        });
        notifyParent('TPAPER_API_REQUEST', { id, action, payload });
      });
    }

    function gradeViaViewer(payload) {
      return new Promise((resolve, reject) => {
        const id = ++nextGradeId;
        const timeout = setTimeout(() => {
          pendingGrades.delete(id);
          reject(new Error('评分服务暂时不可用，请稍后重试'));
        }, 275000);
        pendingGrades.set(id, result => {
          clearTimeout(timeout);
          pendingGrades.delete(id);
          resolve(result);
        });
        notifyParent('TPAPER_GRADE_REQUEST', { id, payload });
      });
    }

    function renderMath(root) {
      window.renderMathInElement?.(root, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '\\[', right: '\\]', display: true },
          { left: '\\(', right: '\\)', display: false },
          { left: '$', right: '$', display: false }
        ],
        ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
        ignoredClasses: ['figure-svg'],
        throwOnError: false
      });
    }

    let katexRendered = false;
    function triggerKaTeX() {
      if (katexRendered || !window.renderMathInElement) return;
      renderMath(document.body);
      katexRendered = true;
    }
    document.addEventListener('DOMContentLoaded', triggerKaTeX);
    window.addEventListener('load', triggerKaTeX);

    function normalizeAnswer(value) {
      return String(value || '').normalize('NFKC').trim().toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    }

    function isFillBlankCorrect(val, correctAnswer) {
      const answer = normalizeAnswer(val);
      const acceptedAnswers = Array.isArray(correctAnswer) ? correctAnswer : [correctAnswer];
      return answer.length > 0 && acceptedAnswers.some(item => answer === normalizeAnswer(item));
    }

    function hasAnswer(value) {
      return Array.isArray(value) ? value.length > 0 : Boolean(String(value ?? '').trim());
    }

    function choiceKey(value) { return String(value).trim().toUpperCase(); }
    function choiceAnswers(q) { return [q.correctAnswer].flat().map(choiceKey); }

    function gradeObjective(q, val) {
      if (q.answerUnconfirmed || q.type === 'long-answer' || !hasAnswer(val)) return null;
      if (q.type === 'fill-blank') return isFillBlankCorrect(val, q.correctAnswer);
      const expected = choiceAnswers(q);
      const selected = [val].flat().map(choiceKey);
      return selected.length === expected.length && selected.every(key => expected.includes(key));
    }

    function recordWrong(id, correct, options) {
      if (correct === null) return;
      const numId = Number(id);
      const wrong = new Set(state.wrong.map(Number));
      const resolved = new Set(state.resolvedWrong.map(Number));
      const wasWrong = wrong.has(numId);
      const prevCount = wrong.size;
      if (correct) {
        wrong.delete(numId);
        if (wasWrong) resolved.add(numId);
      } else {
        wrong.add(numId);
        resolved.delete(numId);
      }
      state.wrong = [...wrong].sort((a, b) => a - b);
      state.resolvedWrong = [...resolved].sort((a, b) => a - b);
      if (state.wrong.length === 0) {
        state.reviewDueAt = 0;
        if (prevCount > 0 && !options?.silentToast) showToast('错题已清零');
      }
    }

    function countAnswered(targetMode) {
      return questions.filter(q => hasAnswer(state[targetMode][q.id])).length;
    }

    function handleSelect(qid, optKey) {
      const q = byId.get(qid);
      const answer = q.type === 'multiple-choice'
        ? Array.from(el('card-' + qid).querySelectorAll('.option-input:checked'), input => JSON.parse(input.value))
        : optKey;
      handleInput(qid, answer);
    }

    function handleInput(qid, val) {
      if (mode === 'exam' && (grading || state.result)) return;
      const q = byId.get(qid);
      const prevAnswered = mode === 'practice' ? countAnswered('practice') : 0;
      if (mode === 'practice' && !practiceStartedAt && hasAnswer(val)) practiceStartedAt = Date.now();
      if (hasAnswer(val)) state[mode][qid] = val;
      else delete state[mode][qid];
      if (mode === 'practice') {
        practiceGrades.delete(qid);
        recordWrong(qid, gradeObjective(q, val));
      }
      save();
      paintQuestion(q);
      updateProgress();
      if (mode === 'practice' && questions.length > 0) {
        const nextAnswered = countAnswered('practice');
        if (prevAnswered < questions.length && nextAnswered === questions.length && q.type === 'single-choice') {
          const idx = recordPracticeHistory();
          openReportModal(idx);
        }
      }
    }

    function toggleStar(qid) {
      const id = Number(qid);
      state.stars = state.stars.includes(id) ? state.stars.filter(v => v !== id) : [...state.stars, id];
      save();
      el('star-' + id).setAttribute('aria-pressed', String(state.stars.includes(id)));
      paintIndex();
    }

    function toggleGuess(qid) {
      const id = Number(qid);
      state.guessed = state.guessed.includes(id) ? state.guessed.filter(v => v !== id) : [...state.guessed, id];
      save();
      el('guess-' + id)?.setAttribute('aria-pressed', String(state.guessed.includes(id)));
      paintIndex();
    }

    function toggleDraft(qid) {
      const draft = el('draft-' + qid);
      draft.hidden = !draft.hidden;
      el('draft-toggle-' + qid).setAttribute('aria-expanded', String(!draft.hidden));
      if (!draft.hidden) el('notes-' + qid).focus();
    }

    function saveDraft(qid, value) {
      state.drafts[qid] = value;
      save();
    }

    function toggleAnswer(qid, open) {
      const button = el('answer-toggle-' + qid);
      const panel = el('expl-' + qid);
      const visible = !button.hidden && (open ?? panel.hidden);
      panel.hidden = !visible;
      if (visible) triggerKaTeX();
      button.setAttribute('aria-expanded', String(visible));
      button.querySelector('span').textContent = visible ? '隐藏答案 & 解析' : '显示答案 & 解析';
    }

    const feedbackIcons = {
      correct: __TP_ICON_CHECK__,
      wrong: __TP_ICON_WRONG__
    };

    function paintQuestion(q, restoreFields = false) {
      const id = Number(q.id);
      const value = state[mode][id];
      const inExam = mode === 'exam';
      const result = inExam ? state.result : null;
      const canReveal = !inExam || Boolean(result);
      const locked = inExam && (grading || Boolean(result));
      const graded = canReveal ? gradeObjective(q, value) : null;
      const expected = q.options ? choiceAnswers(q) : [];
      const selected = hasAnswer(value) ? [value].flat() : [];
      el('card-' + id).querySelectorAll('.option-input').forEach(input => {
        const key = JSON.parse(input.value);
        const checked = selected.includes(key);
        const isAnswer = expected.includes(choiceKey(key));
        const showGrade = !q.answerUnconfirmed && canReveal && (hasAnswer(value) || result);
        if (restoreFields) input.checked = checked;
        input.disabled = locked;
        const label = input.parentElement;
        label.classList.toggle('selected', checked && !showGrade);
        label.classList.toggle('correct-reveal', Boolean(showGrade && isAnswer));
        label.classList.toggle('wrong-reveal', Boolean(showGrade && checked && !isAnswer));
      });
      const input = el('input-' + id);
      if (input) {
        if (restoreFields) input.value = value ?? '';
        input.disabled = locked;
        input.classList.toggle('fill-correct', graded === true);
        input.classList.toggle('fill-wrong', graded === false);
        input.setAttribute('aria-invalid', String(graded === false));
      }
      const feedback = el('instant-feedback-' + id);
      feedback.hidden = graded === null;
      if (graded !== null) {
        const status = graded ? 'correct' : 'wrong';
        feedback.className = 'instant-feedback ' + status;
        feedback.innerHTML = feedbackIcons[status];
        const message = q.type === 'fill-blank'
          ? (graded ? '填空正确' : '填空答案不匹配')
          : (graded ? '回答正确' : '回答错误');
        feedback.append(document.createTextNode(message));
      }
      el('answer-toggle-' + id).hidden = !canReveal;
      if (!canReveal) toggleAnswer(id, false);
      if (restoreFields) {
        el('notes-' + id).value = state.drafts[id] ?? '';
        el('star-' + id).setAttribute('aria-pressed', String(state.stars.includes(id)));
      }
      const guessBtn = el('guess-' + id);
      if (guessBtn) {
        guessBtn.setAttribute('aria-pressed', String(state.guessed.includes(id)));
        guessBtn.disabled = locked;
      }
      const practiceButton = el('practice-grade-' + id);
      const practice = practiceGrades.get(id);
      if (practiceButton) {
        practiceButton.hidden = inExam;
        practiceButton.disabled = practice?.state === 'pending';
      }
      if (el('grade-status-' + id)) {
        const status = inExam ? result?.grades[id] : practice;
        setGradingStatus(id, status?.text ?? (inExam && q.type === 'long-answer' && !q.answerUnconfirmed ? '交卷后评分' : ''), status?.state ?? '');
      }
    }

    function setGradingStatus(qid, message, status) {
      const node = el('grade-status-' + qid);
      const text = String(message).replace(emoji, '');
      node.replaceChildren();
      let offset = 0;
      for (const match of text.matchAll(markdownCode)) {
        node.append(text.slice(offset, match.index));
        const code = document.createElement('code');
        code.textContent = match[1] ?? match[2];
        if (match[1] !== undefined) {
          const wrap = document.createElement('div');
          wrap.className = 'tp-code-wrap';
          const pre = document.createElement('pre');
          pre.className = 'tp-code-block';
          pre.tabIndex = 0;
          pre.append(code);
          wrap.append(pre);
          node.append(wrap);
        } else {
          code.className = 'tp-inline-code';
          node.append(code);
        }
        offset = match.index + match[0].length;
      }
      node.append(text.slice(offset));
      node.className = 'grading-status ' + status;
      node.hidden = !text;
      if (text) {
        enhanceCodeBlocks(node);
        renderMath(node);
      }
    }

    function updateProgress() {
      const total = questions.length;
      const answered = countAnswered(mode);
      const graded = mode === 'practice'
        ? questions.map(q => gradeObjective(q, state.practice[q.id])).filter(value => value !== null)
        : [];
      const result = mode === 'exam' ? state.result : null;
      const attempts = result?.gradedCount ?? graded.length;
      const correct = result?.correctCount ?? graded.filter(Boolean).length;
      const percent = total ? Math.round(answered / total * 100) : 0;
      el('paperProgress').setAttribute('aria-valuenow', String(percent));
      document.body.style.setProperty('--progress', String(total ? answered / total : 0));
      el('answeredStat').textContent = answered + ' / ' + total;
      el('accuracyStat').textContent = attempts ? Math.round(correct / attempts * 100) + '%' : '—';
      el('wrongStat').textContent = state.wrong.length;
      el('reviewWrong').disabled = !state.wrong.length;
      if (openReportBtn) {
        openReportBtn.hidden = !(state.history.length > 0 || state.result || (mode === 'practice' && total > 0 && answered === total));
      }
      if (practiceDoneBar) {
        practiceDoneBar.hidden = !(mode === 'practice' && total > 0 && answered === total && reviewQueue === null);
      }
      paintIndex();
      notifyParent('TPAPER_PROGRESS', { answered, total, percent });
    }

    function refresh() {
      const inExam = mode === 'exam';
      const result = inExam ? state.result : null;
      el('practiceMode').setAttribute('aria-pressed', String(!inExam));
      el('examMode').setAttribute('aria-pressed', String(inExam));
      el('practiceMode').disabled = grading;
      el('examMode').disabled = grading;
      el('timerBadge').hidden = !inExam;
      el('submitBtn').hidden = !inExam || Boolean(result) || (!state.startedAt && !grading);
      el('submitBtn').disabled = grading;
      el('submitBtn').textContent = grading ? '评分中…' : '交卷';
      el('startQuestions').textContent = inExam ? (result ? '查看成绩' : state.startedAt ? '继续模拟考' : '开始模拟考') : '开始刷题';
      el('reviewWrong').hidden = inExam && !result;
      el('scoreBanner').hidden = !result;
      if (result) {
        el('scoreDisplay').textContent = result.score + ' / ' + maxScore;
        const deltaInfo = computePredictionDelta(result.predictedScore, result.score);
        el('scoreSummary').textContent = '用时 ' + formatTime(result.durationSeconds) +
          (deltaInfo ? ' · ' + deltaInfo.compact : '') +
          (result.gradingUnavailableCount ? ' · ' + result.gradingUnavailableCount + ' 道主观题未获得评分' : '');
      }
      questions.forEach(q => paintQuestion(q, true));
      updateNavigation();
      updateProgress();
      tick();
    }

    function setMode(next) {
      if (grading || next === mode) return;
      mode = next;
      state.mode = mode;
      reviewQueue = null;
      if (mode === 'exam' && (!mobile.matches || document.body.classList.contains('in-question'))) startExam();
      save();
      refresh();
    }

    function startExam() {
      if (!state.startedAt && !state.result) {
        state.startedAt = Date.now();
        save();
      }
    }

    function retakeExam() {
      if (grading) return;
      reportDialog?.open && reportDialog.close();
      state.exam = {};
      state.result = null;
      state.guessed = [];
      state.startedAt = Date.now();
      mode = 'exam';
      state.mode = 'exam';
      reviewQueue = null;
      activeIndex = 0;
      document.body.classList.add('in-question');
      save();
      refresh();
      showQuestion(0);
    }

    function formatTime(seconds) {
      const s = Math.max(0, Math.round(Number(seconds) || 0));
      return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }

    function formatShortDate(iso) {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }

    function elapsedSeconds() {
      const elapsed = state.startedAt ? Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000)) : 0;
      return examDuration ? Math.min(examDuration, elapsed) : elapsed;
    }

    function tick() {
      if (mode !== 'exam') return;
      const elapsed = state.result?.durationSeconds ?? elapsedSeconds();
      const remaining = examDuration - elapsed;
      el('timerText').textContent = formatTime(examDuration ? remaining : elapsed);
      el('timerBadge').classList.toggle('timer-warning', Boolean(state.startedAt && !state.result && examDuration && remaining < 300));
      if (state.startedAt && examDuration && elapsed >= examDuration && !state.result && !grading) {
        if (predictDialog?.open) predictDialog.close();
        submitTest({ bypassPrediction: true });
      }
    }

    async function requestSubjectiveGrade(q, answer) {
      if (window.location.protocol === 'file:' && !useViewerBridge) {
        return { grade: null, error: '当前为离线单文件模式，可点击下方查看参考答案对比' };
      }
      if (!hasAnswer(answer)) return { grade: null, error: '未填写答案' };
      const passage = q.passageId && Object.hasOwn(paperData.passages ?? {}, q.passageId) ? paperData.passages[q.passageId] : null;
      const passageContent = typeof passage === 'string' ? passage : passage?.content;
      const question = [q.question, q.formula, typeof q.code === 'string' ? q.code : q.code?.body,
        passageContent ? ['阅读材料', passage?.title, passageContent].filter(Boolean).join('\n') : null].filter(Boolean).join('\n\n');
      const payload = {
        question, answer, referenceAnswer: q.correctAnswer, explanation: q.explanation, points: q.points
      };
      if (useViewerBridge) {
        const result = await gradeViaViewer(payload);
        if (!result?.success || !result.grade) throw new Error(result?.error || '大模型评分失败');
        return { grade: result.grade };
      }
      const response = await fetch(gradingEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(135000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success || !data.grade) throw new Error(data.error || '大模型评分失败');
      return { grade: data.grade };
    }

    async function submitPracticeGrade(qid) {
      const q = byId.get(qid);
      if (mode !== 'practice' || !el('practice-grade-' + qid) || practiceGrades.get(qid)?.state === 'pending') return;
      const pending = { text: '正在评分…', state: 'pending' };
      practiceGrades.set(qid, pending);
      paintQuestion(q);
      const result = await requestSubjectiveGrade(q, state.practice[qid]).catch(error => ({ grade: null, error: error.message }));
      if (practiceGrades.get(qid) !== pending) return;
      if (result.grade) {
        const pts = Math.max(0, Math.min(Number(q.points) || 0, Number(result.grade.score) || 0));
        const full = (Number(q.points) || 0) === 0 || pts >= (Number(q.points) || 0) - 0.01;
        practiceGrades.set(qid, { text: formatGrade(q, result.grade), state: 'success', earned: pts });
        recordWrong(qid, full);
        save();
        if (mode === 'practice') {
          paintQuestion(q);
          updateProgress();
          if (questions.length > 0 && countAnswered('practice') === questions.length) {
            const idx = recordPracticeHistory();
            openReportModal(idx);
          }
        }
      } else {
        const text = result.error || '评分服务暂时不可用，请稍后重试';
        practiceGrades.set(qid, { text, state: 'error' });
        if (mode === 'practice') paintQuestion(q);
      }
    }

    function formatGrade(q, grade) {
      const points = Math.max(0, Math.min(q.points, Number(grade.score) || 0));
      return '模型评分：' + points + ' / ' + q.points + ' 分。' + (grade.feedback ? '\n' + grade.feedback : '');
    }

    function getTypeLabel(type) {
      return TYPE_LABELS[type] || type;
    }

    function computePredictionDelta(predictedScore, actualScore) {
      if (typeof predictedScore !== 'number' || !Number.isFinite(predictedScore)) return null;
      const predicted = roundScore(Math.max(0, predictedScore));
      const actual = roundScore(Math.max(0, actualScore));
      const delta = roundScore(predicted - actual);
      if (Math.abs(delta) < 0.05) {
        return { predicted, actual, delta: 0, status: 'exact', text: '自评 ' + predicted + ' vs 实得 ' + actual + ' · 精准命中', compact: '精准命中' };
      }
      if (delta > 0) {
        return { predicted, actual, delta, status: 'over', text: '自评 ' + predicted + ' vs 实得 ' + actual + ' · 高估 ' + delta + ' 分', compact: '高估 ' + delta + ' 分' };
      }
      return { predicted, actual, delta, status: 'under', text: '自评 ' + predicted + ' vs 实得 ' + actual + ' · 低估 ' + Math.abs(delta) + ' 分', compact: '低估 ' + Math.abs(delta) + ' 分' };
    }

    function extractTrap(annotations) {
      if (!Array.isArray(annotations) || !annotations.length) return '';
      const pick = annotations.find(a => a?.color === 'red' && a.text?.trim())
        || annotations.find(a => /陷阱|易错|注意/.test(a?.label || '') && a.text?.trim())
        || annotations.find(a => a?.text?.trim());
      const raw = (pick?.text || '').replace(/\s+/g, ' ').trim();
      return raw.length > 64 ? raw.slice(0, 64) + '…' : raw;
    }

    function extractTrapsList(annotations) {
      if (!Array.isArray(annotations)) return [];
      return annotations
        .filter(a => a?.text?.trim())
        .sort((a, b) => (b.color === 'red' ? 1 : 0) - (a.color === 'red' ? 1 : 0))
        .map(a => a.text.replace(/\s+/g, ' ').trim())
        .slice(0, 3);
    }

    function buildTypeBreakdown(typeStats) {
      if (!typeStats || typeof typeStats !== 'object') return [];
      return Object.entries(typeStats)
        .filter(([, stat]) => stat && stat.total > 0)
        .map(([type, stat]) => {
          const earned = roundScore(stat.earned);
          const total = roundScore(stat.total);
          const lost = roundScore(Math.max(0, total - earned));
          return {
            type,
            label: getTypeLabel(type),
            earned,
            total,
            lost,
            count: stat.count || 0,
            rate: total > 0 ? Math.max(0, Math.min(1, earned / total)) : 0
          };
        })
        .sort((a, b) => {
          if (b.lost !== a.lost) return b.lost - a.lost;
          const ia = TYPE_ORDER.indexOf(a.type);
          const ib = TYPE_ORDER.indexOf(b.type);
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });
    }

    function detectWeakStreaks(histories) {
      const ordered = [...(histories || [])]
        .filter(h => h?.typeStats && Object.keys(h.typeStats).length > 0)
        .sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0));
      const perType = new Map();
      for (const h of ordered) {
        for (const [type, stat] of Object.entries(h.typeStats)) {
          if (!stat || stat.total <= 0) continue;
          const arr = perType.get(type) || [];
          arr.push(Math.max(0, Math.min(1, stat.earned / stat.total)));
          perType.set(type, arr);
        }
      }
      const alerts = [];
      for (const [type, rates] of perType.entries()) {
        let streak = 0;
        for (let i = rates.length - 1; i >= 0; i--) {
          if (rates[i] < 0.6) streak++;
          else break;
        }
        if (streak >= 3) {
          const tail = rates.slice(-streak);
          const avgRate = tail.reduce((s, r) => s + r, 0) / tail.length;
          alerts.push({ type, label: getTypeLabel(type), streak, avgRate });
        }
      }
      return alerts.sort((a, b) => a.avgRate - b.avgRate || b.streak - a.streak);
    }

    function buildTypeStatsFromEarned(earnedMap) {
      const stats = {};
      for (const q of questions) {
        if (q.answerUnconfirmed) continue;
        const pts = Math.max(0, Number(q.points) || 0);
        const earned = Math.max(0, Math.min(pts, Number(earnedMap[Number(q.id)]) || 0));
        const bucket = stats[q.type] || { earned: 0, total: 0, count: 0 };
        bucket.earned = roundScore(bucket.earned + earned);
        bucket.total = roundScore(bucket.total + pts);
        bucket.count += 1;
        stats[q.type] = bucket;
      }
      return stats;
    }

    function parseScoreFromGradeText(text) {
      const match = String(text || '').match(/模型评分：\s*([0-9]+(?:\.[0-9]+)?)/);
      return match ? Number(match[1]) : 0;
    }

    function buildQuestionDetailsForEntry(entry) {
      const isExamEntry = entry.mode !== 'practice';
      const matchesLatestExam = isExamEntry && state.result && (
        state.result.historyDate === entry.date ||
        (roundScore(state.result.score) === roundScore(entry.score) && state.result.durationSeconds === entry.durationSec)
      );
      const wrongSet = new Set(Array.isArray(entry.wrongIds) ? entry.wrongIds.map(Number) : []);
      const guessedSet = new Set(Array.isArray(entry.guessedIds) ? entry.guessedIds.map(Number) : []);
      const wrongList = [];
      const luckyList = [];
      for (const q of questions) {
        if (q.answerUnconfirmed) continue;
        const id = Number(q.id);
        const idx = indexById.get(id) ?? 0;
        const pts = Math.max(0, Number(q.points) || 0);
        let earned;
        let userAnswer;
        if (matchesLatestExam) {
          userAnswer = state.exam[id];
          if (q.type === 'long-answer') {
            const g = state.result.grades?.[id];
            earned = g?.state === 'success'
              ? (typeof g.score === 'number' ? g.score : parseScoreFromGradeText(g.text))
              : 0;
          } else {
            earned = gradeObjective(q, userAnswer) === true ? pts : 0;
          }
        } else if (entry.mode === 'practice') {
          userAnswer = state.practice[id];
          if (q.type === 'long-answer') {
            earned = practiceGrades.get(id)?.earned ?? (wrongSet.has(id) ? 0 : (hasAnswer(userAnswer) ? pts : 0));
          } else {
            earned = gradeObjective(q, userAnswer) === true ? pts : 0;
          }
        } else {
          earned = wrongSet.has(id) ? 0 : pts;
        }
        earned = roundScore(Math.max(0, Math.min(pts, earned)));
        const lost = roundScore(Math.max(0, pts - earned));
        const isWrong = entry.wrongIds ? wrongSet.has(id) : (pts > 0 && earned < pts - 0.01);
        const isGuessed = guessedSet.has(id);
        const item = {
          id,
          index: idx,
          type: q.type,
          typeLabel: getTypeLabel(q.type),
          section: q.section || '',
          question: String(q.question || ''),
          userAnswer: Array.isArray(userAnswer) ? userAnswer.join(',') : (userAnswer == null ? '' : String(userAnswer)),
          correctAnswer: Array.isArray(q.correctAnswer) ? q.correctAnswer.join('、') : (q.correctAnswer == null ? '' : String(q.correctAnswer)),
          points: roundScore(pts),
          earned,
          lost: lost > 0 ? lost : (isWrong ? roundScore(pts) : 0),
          guessed: isGuessed,
          trap: extractTrap(q.annotations),
          traps: extractTrapsList(q.annotations)
        };
        if (isWrong) wrongList.push(item);
        else if (isGuessed && pts > 0) luckyList.push(item);
      }
      wrongList.sort((a, b) => b.lost - a.lost || a.index - b.index);
      luckyList.sort((a, b) => b.points - a.points || a.index - b.index);
      return { wrongList, luckyList };
    }

    function recordPracticeHistory() {
      const sigObj = {
        a: state.practice,
        g: state.guessed,
        s: [...practiceGrades.entries()].filter(([, v]) => typeof v.earned === 'number').map(([k, v]) => [k, v.earned])
      };
      const sig = JSON.stringify(sigObj);
      if (sig === lastPracticeSig && state.history.length > 0 && state.history[state.history.length - 1].mode === 'practice') {
        return state.history.length - 1;
      }
      const earnedMap = {};
      const wrongIds = [];
      let earnedSum = 0;
      for (const q of questions) {
        if (q.answerUnconfirmed) continue;
        const id = Number(q.id);
        const pts = Math.max(0, Number(q.points) || 0);
        let earned = 0;
        if (q.type === 'long-answer') {
          const pg = practiceGrades.get(id);
          earned = typeof pg?.earned === 'number' ? pg.earned : 0;
          if (typeof pg?.earned === 'number' && pts > 0 && earned < pts - 0.01) wrongIds.push(id);
        } else {
          const ok = gradeObjective(q, state.practice[id]);
          earned = ok === true ? pts : 0;
          if (ok === false || !hasAnswer(state.practice[id])) wrongIds.push(id);
        }
        earnedMap[id] = earned;
        earnedSum += earned;
      }
      const typeStats = buildTypeStatsFromEarned(earnedMap);
      const durationSec = practiceStartedAt ? Math.max(1, Math.round((Date.now() - practiceStartedAt) / 1000)) : 0;
      const entry = {
        score: roundScore(earnedSum),
        total: roundScore(maxScore),
        durationSec,
        date: new Date().toISOString(),
        mode: 'practice',
        ...(state.guessed.length ? { guessedIds: [...state.guessed] } : {}),
        ...(wrongIds.length ? { wrongIds: cleanIntList(wrongIds) } : {}),
        ...(Object.keys(typeStats).length ? { typeStats } : {})
      };
      state.history = [...state.history, entry].slice(-MAX_HISTORY);
      if (state.wrong.length > 0) state.reviewDueAt = Date.now() + REVIEW_DELAY_MS;
      else state.reviewDueAt = 0;
      lastPracticeSig = sig;
      save();
      updateProgress();
      return state.history.length - 1;
    }

    function openPredictModal() {
      if (!predictDialog) {
        void submitTest({ bypassPrediction: true });
        return;
      }
      const answeredPoints = questions.reduce((sum, q) => {
        if (q.answerUnconfirmed) return sum;
        return sum + (hasAnswer(state.exam[q.id]) ? (Number(q.points) || 0) : 0);
      }, 0);
      const step = maxScore > 100 ? 5 : 1;
      const defaultGuess = Math.max(0, Math.min(maxScore, Math.round((answeredPoints * 0.75) / step) * step));
      const slider = el('predictSlider');
      slider.min = '0';
      slider.max = String(maxScore);
      slider.step = String(step);
      slider.value = String(defaultGuess);
      el('predictValue').textContent = String(defaultGuess);
      el('predictMax').textContent = '/ ' + maxScore + ' 分';
      el('predictTickMid').textContent = String(Math.round(maxScore * 0.6));
      el('predictTickMax').textContent = String(maxScore);
      if (!predictDialog.open) predictDialog.showModal();
    }

    async function submitTest(options) {
      if (grading || mode !== 'exam' || state.result || !state.startedAt) return;
      if (!options?.bypassPrediction) {
        openPredictModal();
        return;
      }
      const rawPred = options?.predictedScore;
      const predictedScore = typeof rawPred === 'number' && Number.isFinite(rawPred) && rawPred >= 0
        ? roundScore(Math.min(maxScore, rawPred))
        : undefined;
      const hadWrongBefore = state.wrong.length > 0;
      grading = true;
      const durationSeconds = elapsedSeconds();
      refresh();
      const grades = {};
      const earnedMap = {};
      const attemptWrongIds = [];
      let score = 0;
      let correctCount = 0;
      let gradedCount = 0;
      let gradingUnavailableCount = 0;

      await Promise.all(questions.map(async q => {
        if (q.answerUnconfirmed) return;
        const id = Number(q.id);
        const pts = Math.max(0, Number(q.points) || 0);
        const answer = state.exam[id];
        let correct;
        if (q.type === 'long-answer') {
          if (hasAnswer(answer)) setGradingStatus(id, '正在评分…', 'pending');
          const result = await requestSubjectiveGrade(q, answer)
            .catch(error => ({ grade: null, error: error.message }));
          if (!result.grade) {
            if (hasAnswer(answer)) gradingUnavailableCount++;
            grades[id] = { text: result.error || '评分服务暂时不可用，请稍后重试', state: 'error', score: 0 };
            earnedMap[id] = 0;
            if (!hasAnswer(answer)) {
              attemptWrongIds.push(id);
              recordWrong(id, false, { silentToast: true });
            }
            return;
          }
          const points = Math.max(0, Math.min(pts, Number(result.grade.score) || 0));
          score += points;
          earnedMap[id] = points;
          correct = pts === 0 || points >= pts - 0.01;
          grades[id] = {
            text: formatGrade(q, result.grade),
            state: 'success',
            score: points
          };
        } else {
          correct = gradeObjective(q, answer) === true;
          earnedMap[id] = correct ? pts : 0;
          if (correct) score += pts;
        }
        gradedCount++;
        if (correct) correctCount++;
        else attemptWrongIds.push(id);
        recordWrong(id, correct, { silentToast: true });
      }));

      score = Number(score.toFixed(2));
      const historyDate = new Date().toISOString();
      const typeStats = buildTypeStatsFromEarned(earnedMap);
      const sortedWrong = cleanIntList(attemptWrongIds);
      const historyEntry = {
        score: roundScore(score),
        total: roundScore(maxScore),
        durationSec: durationSeconds,
        date: historyDate,
        mode: 'exam',
        ...(predictedScore !== undefined ? { predictedScore } : {}),
        ...(state.guessed.length ? { guessedIds: [...state.guessed] } : {}),
        ...(sortedWrong.length ? { wrongIds: sortedWrong } : {}),
        ...(Object.keys(typeStats).length ? { typeStats } : {})
      };
      state.history = [...state.history, historyEntry].slice(-MAX_HISTORY);
      if (state.wrong.length > 0) {
        state.reviewDueAt = Date.now() + REVIEW_DELAY_MS;
      } else {
        state.reviewDueAt = 0;
        if (hadWrongBefore) showToast('错题已清零');
      }
      state.result = {
        score,
        correctCount,
        durationSeconds,
        gradingUnavailableCount,
        gradedCount,
        grades,
        historyDate,
        ...(predictedScore !== undefined ? { predictedScore } : {})
      };
      grading = false;
      save();
      document.body.classList.add('in-question');
      closeDrawer(false);
      refresh();
      el('scoreBanner').focus();
      el('scoreBanner').scrollIntoView({ block: 'nearest' });
      notifyParent('TPAPER_SUBMIT', {
        score, maxScore, correctCount, totalQuestions: questions.length,
        durationSeconds, gradingUnavailableCount
      });
      openReportModal(state.history.length - 1);
    }

    function ensureReportEntry(requestedIndex) {
      if (typeof requestedIndex === 'number' && state.history[requestedIndex]) return requestedIndex;
      if (state.history.length > 0) return state.history.length - 1;
      if (state.result) {
        const earnedMap = {};
        const wrongIds = [];
        for (const q of questions) {
          if (q.answerUnconfirmed) continue;
          const id = Number(q.id);
          const pts = Math.max(0, Number(q.points) || 0);
          let earned = 0;
          if (q.type === 'long-answer') {
            const g = state.result.grades?.[id];
            earned = g?.state === 'success' ? (typeof g.score === 'number' ? g.score : parseScoreFromGradeText(g.text)) : 0;
          } else {
            earned = gradeObjective(q, state.exam[id]) === true ? pts : 0;
          }
          earnedMap[id] = earned;
          if (pts > 0 && earned < pts - 0.01) wrongIds.push(id);
        }
        state.history = [{
          score: roundScore(state.result.score),
          total: roundScore(maxScore),
          durationSec: state.result.durationSeconds || 0,
          date: state.result.historyDate || new Date().toISOString(),
          mode: 'exam',
          ...(typeof state.result.predictedScore === 'number' ? { predictedScore: state.result.predictedScore } : {}),
          ...(state.guessed.length ? { guessedIds: [...state.guessed] } : {}),
          ...(wrongIds.length ? { wrongIds } : {}),
          typeStats: buildTypeStatsFromEarned(earnedMap)
        }];
        save();
        return 0;
      }
      if (countAnswered('practice') > 0) return recordPracticeHistory();
      return -1;
    }

    function openReportModal(requestedIndex) {
      const idx = ensureReportEntry(requestedIndex);
      if (idx < 0 || !reportDialog) return;
      activeReportIndex = idx;
      renderReportModal();
      if (!reportDialog.open) reportDialog.showModal();
    }

    function renderReportModal() {
      const entry = state.history[activeReportIndex];
      const body = el('reportDialogBody');
      if (!entry || !body) return;
      body.replaceChildren();

      if (state.history.length > 1) {
        const tabs = document.createElement('div');
        tabs.className = 'report-history-tabs';
        const start = Math.max(0, state.history.length - 5);
        for (let i = state.history.length - 1; i >= start; i--) {
          const item = state.history[i];
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(i === activeReportIndex));
          btn.textContent = (item.mode === 'practice' ? '刷题 ' : '模考 ') + roundScore(item.score) + '分 · ' + formatShortDate(item.date);
          btn.addEventListener('click', () => {
            activeReportIndex = i;
            renderReportModal();
          });
          tabs.append(btn);
        }
        body.append(tabs);
      }

      const acc = entry.total > 0 ? Math.round(Math.max(0, Math.min(1, entry.score / entry.total)) * 100) : 0;
      const hero = document.createElement('div');
      hero.className = 'report-hero';
      const heroLeft = document.createElement('div');
      const scoreMain = document.createElement('div');
      scoreMain.className = 'report-score-main';
      const strong = document.createElement('strong');
      strong.textContent = String(roundScore(entry.score));
      const denom = document.createElement('span');
      denom.textContent = '/ ' + roundScore(entry.total) + ' 分';
      scoreMain.append(strong, denom);
      const metaRow = document.createElement('div');
      metaRow.className = 'report-meta-row';
      metaRow.style.marginTop = '6px';
      const metaParts = [
        (entry.mode === 'practice' ? '刷题' : '模拟考'),
        '得分率 ' + acc + '%',
        '用时 ' + formatTime(entry.durationSec)
      ];
      if (state.resolvedWrong.length > 0) metaParts.push('已封堵 ' + state.resolvedWrong.length);
      metaParts.forEach(text => {
        const s = document.createElement('span');
        s.textContent = text;
        metaRow.append(s);
      });
      heroLeft.append(scoreMain, metaRow);
      hero.append(heroLeft);

      const delta = computePredictionDelta(entry.predictedScore, entry.score);
      if (delta) {
        const pill = document.createElement('span');
        pill.className = 'report-pill report-pill--' + delta.status;
        pill.textContent = delta.text;
        hero.append(pill);
      } else if (state.wrong.length === 0) {
        const pill = document.createElement('span');
        pill.className = 'report-pill report-pill--exact';
        pill.textContent = '错题已清零';
        hero.append(pill);
      }
      body.append(hero);

      const streaks = detectWeakStreaks(state.history);
      if (streaks.length > 0) {
        const warn = document.createElement('div');
        warn.className = 'report-streak';
        warn.setAttribute('role', 'status');
        warn.textContent = '连续预警 · ' + streaks.map(s => s.label + ' 连续 ' + s.streak + ' 次 <60%（均分 ' + Math.round(s.avgRate * 100) + '%）').join(' · ');
        body.append(warn);
      }

      const breakdown = buildTypeBreakdown(entry.typeStats);
      if (breakdown.length > 0) {
        const sec = document.createElement('section');
        sec.className = 'report-section';
        const heading = document.createElement('div');
        heading.className = 'report-section-title';
        heading.textContent = '题型得分';
        sec.append(heading);
        for (const row of breakdown) {
          const r = document.createElement('div');
          r.className = 'type-row';
          const head = document.createElement('div');
          head.className = 'type-row-head';
          const name = document.createElement('span');
          name.className = 'type-row-name';
          name.textContent = row.label + ' (' + row.count + ')';
          const stat = document.createElement('span');
          stat.className = 'type-row-stat';
          const frac = document.createElement('span');
          frac.textContent = row.earned + ' / ' + row.total;
          stat.append(frac);
          if (row.lost > 0) {
            const lostEl = document.createElement('span');
            lostEl.className = 'type-row-lost';
            lostEl.textContent = '-' + row.lost;
            stat.append(lostEl);
          }
          const pctEl = document.createElement('span');
          pctEl.textContent = Math.round(row.rate * 100) + '%';
          stat.append(pctEl);
          head.append(name, stat);
          const bar = document.createElement('div');
          bar.className = 'type-bar';
          const fill = document.createElement('span');
          fill.style.width = Math.round(row.rate * 100) + '%';
          if (row.rate >= 0.8) fill.className = 'is-good';
          else if (row.rate < 0.6) fill.className = 'is-low';
          bar.append(fill);
          r.append(head, bar);
          sec.append(r);
        }
        body.append(sec);
      }

      const detail = buildQuestionDetailsForEntry(entry);

      if (detail.wrongList.length > 0) {
        const sec = document.createElement('section');
        sec.className = 'report-section';
        const heading = document.createElement('div');
        heading.className = 'report-section-title';
        const t = document.createElement('span');
        t.textContent = '失分题';
        const c = document.createElement('span');
        c.textContent = detail.wrongList.length + ' 题';
        heading.append(t, c);
        sec.append(heading);
        const list = document.createElement('div');
        list.className = 'risk-list';
        for (const item of detail.wrongList) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'risk-item';
          const main = document.createElement('div');
          main.className = 'risk-item-main';
          const top = document.createElement('div');
          top.className = 'risk-item-top';
          const num = document.createElement('span');
          num.className = 'q-number';
          num.textContent = '第 ' + (item.index + 1) + ' 题';
          const typ = document.createElement('span');
          typ.textContent = item.typeLabel;
          top.append(num, typ);
          if (item.guessed) {
            const gp = document.createElement('span');
            gp.className = 'report-pill report-pill--guess';
            gp.textContent = '蒙的';
            top.append(gp);
          }
          main.append(top);
          if (item.trap) {
            const trap = document.createElement('div');
            trap.className = 'risk-item-trap';
            trap.textContent = item.trap;
            main.append(trap);
          }
          const scoreTag = document.createElement('span');
          scoreTag.className = 'risk-item-score';
          scoreTag.textContent = '-' + item.lost + ' 分';
          btn.append(main, scoreTag);
          btn.addEventListener('click', () => {
            reportDialog.close();
            reviewQueue = null;
            jumpToQuestion(item.index);
            if (mode === 'practice' || state.result) toggleAnswer(item.id, true);
          });
          list.append(btn);
        }
        sec.append(list);
        body.append(sec);
      }

      if (detail.luckyList.length > 0) {
        const sec = document.createElement('section');
        sec.className = 'report-section';
        const heading = document.createElement('div');
        heading.className = 'report-section-title';
        const t = document.createElement('span');
        t.textContent = '蒙对但高危';
        const c = document.createElement('span');
        c.textContent = detail.luckyList.length + ' 题';
        heading.append(t, c);
        sec.append(heading);
        const list = document.createElement('div');
        list.className = 'risk-list';
        for (const item of detail.luckyList) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'risk-item';
          const main = document.createElement('div');
          main.className = 'risk-item-main';
          const top = document.createElement('div');
          top.className = 'risk-item-top';
          const num = document.createElement('span');
          num.className = 'q-number';
          num.textContent = '第 ' + (item.index + 1) + ' 题';
          const typ = document.createElement('span');
          typ.textContent = item.typeLabel;
          top.append(num, typ);
          main.append(top);
          if (item.trap) {
            const trap = document.createElement('div');
            trap.className = 'risk-item-trap risk-item-trap--guess';
            trap.textContent = item.trap;
            main.append(trap);
          }
          const scoreTag = document.createElement('span');
          scoreTag.className = 'risk-item-score risk-item-score--guess';
          scoreTag.textContent = '+' + item.points + ' 分';
          btn.append(main, scoreTag);
          btn.addEventListener('click', () => {
            reportDialog.close();
            reviewQueue = null;
            jumpToQuestion(item.index);
            if (mode === 'practice' || state.result) toggleAnswer(item.id, true);
          });
          list.append(btn);
        }
        sec.append(list);
        body.append(sec);
      }

      const diagSec = document.createElement('section');
      diagSec.className = 'report-section';
      const diagHead = document.createElement('div');
      diagHead.className = 'report-section-title';
      const diagTitle = document.createElement('span');
      diagTitle.textContent = 'AI 深度诊断';
      const diagBtn = document.createElement('button');
      diagBtn.type = 'button';
      diagBtn.disabled = diagnoseBusy || !(entry.total > 0);
      diagBtn.textContent = diagnoseBusy ? '诊断中…' : (entry.aiDiagnosis ? '重新诊断' : 'AI 深度诊断');
      diagBtn.style.minHeight = '28px';
      diagBtn.style.padding = '3px 10px';
      diagBtn.style.fontSize = '.78rem';
      const diagStatus = document.createElement('div');
      diagStatus.className = 'diag-status';
      diagStatus.hidden = true;
      diagBtn.addEventListener('click', () => void runAiDiagnose(activeReportIndex, detail, diagBtn, diagStatus));
      diagHead.append(diagTitle, diagBtn);
      diagSec.append(diagHead);
      if (entry.aiDiagnosis) {
        const box = document.createElement('div');
        box.className = 'diag-box';
        if (entry.aiDiagnosis.summary) {
          const sum = document.createElement('p');
          sum.className = 'diag-summary';
          sum.textContent = entry.aiDiagnosis.summary;
          box.append(sum);
        }
        if (Array.isArray(entry.aiDiagnosis.actions) && entry.aiDiagnosis.actions.length) {
          const ol = document.createElement('ol');
          ol.className = 'diag-list';
          for (const act of entry.aiDiagnosis.actions.slice(0, 3)) {
            const li = document.createElement('li');
            li.textContent = act;
            ol.append(li);
          }
          box.append(ol);
        }
        if (Array.isArray(entry.aiDiagnosis.traps) && entry.aiDiagnosis.traps.length) {
          const trapsWrap = document.createElement('div');
          trapsWrap.className = 'diag-traps';
          for (const tr of entry.aiDiagnosis.traps) {
            const chip = document.createElement('span');
            chip.className = 'diag-trap';
            chip.textContent = tr;
            trapsWrap.append(chip);
          }
          box.append(trapsWrap);
        }
        diagSec.append(box);
      }
      diagSec.append(diagStatus);
      body.append(diagSec);

      const variantStatus = document.createElement('div');
      variantStatus.className = 'diag-status';
      variantStatus.hidden = true;

      const actions = document.createElement('div');
      actions.className = 'report-actions';
      const wrongOnlyBtn = document.createElement('button');
      wrongOnlyBtn.type = 'button';
      wrongOnlyBtn.textContent = '只看错题';
      wrongOnlyBtn.disabled = state.wrong.length === 0;
      wrongOnlyBtn.addEventListener('click', () => {
        reportDialog.close();
        reviewWrong();
      });

      const wrongIdsForMock = detail.wrongList.length ? detail.wrongList.map(i => i.id) : [...state.wrong];
      const variantBtn = document.createElement('button');
      variantBtn.type = 'button';
      variantBtn.textContent = '一键出错题变式卷';
      variantBtn.disabled = wrongIdsForMock.length === 0;
      variantBtn.addEventListener('click', () => void triggerWrongVariantMock(wrongIdsForMock, variantBtn, variantStatus));

      const posterBtn = document.createElement('button');
      posterBtn.type = 'button';
      posterBtn.textContent = '生成战报图';
      posterBtn.addEventListener('click', () => downloadReportPoster(entry, detail));

      const retakeBtn = document.createElement('button');
      retakeBtn.type = 'button';
      retakeBtn.className = 'primary';
      retakeBtn.textContent = '再考一次';
      retakeBtn.addEventListener('click', retakeExam);

      actions.append(wrongOnlyBtn, variantBtn, posterBtn, retakeBtn);
      body.append(actions, variantStatus);
    }

    async function runAiDiagnose(historyIndex, detail, btn, statusNode) {
      if (diagnoseBusy) return;
      const entry = state.history[historyIndex];
      if (!entry) return;
      const url = useViewerBridge ? null : resolveApiUrl('/api/papers/diagnose');
      if (!useViewerBridge && !url) {
        statusNode.hidden = false;
        statusNode.className = 'diag-status is-error';
        statusNode.textContent = offlineNotice(' AI 深度诊断');
        return;
      }
      diagnoseBusy = true;
      btn.disabled = true;
      btn.textContent = '诊断中…';
      statusNode.hidden = true;
      try {
        const bodyPayload = {
          paperId: paperData.id,
          paperTitle: String(paperData.title || paperData.id || '试卷').trim(),
          ...(paperData.subject ? { subject: String(paperData.subject) } : {}),
          score: entry.score,
          total: entry.total,
          ...(typeof entry.predictedScore === 'number' ? { predictedScore: entry.predictedScore } : {}),
          durationSec: entry.durationSec,
          ...(entry.typeStats ? { typeStats: entry.typeStats } : {}),
          wrongItems: detail.wrongList.map(item => ({
            id: item.id,
            type: item.type || 'single-choice',
            ...(item.section ? { section: item.section } : {}),
            question: item.question.trim() || ('第 ' + (item.index + 1) + ' 题'),
            ...(item.userAnswer ? { userAnswer: item.userAnswer } : {}),
            ...(item.correctAnswer ? { correctAnswer: item.correctAnswer } : {}),
            points: item.points,
            earned: item.earned,
            ...(item.traps.length ? { traps: item.traps } : {})
          })),
          ...(detail.luckyList.length ? {
            guessedCorrectItems: detail.luckyList.map(item => ({
              id: item.id,
              type: item.type || 'single-choice',
              ...(item.section ? { section: item.section } : {}),
              question: item.question.trim() || ('第 ' + (item.index + 1) + ' 题'),
              ...(item.traps.length ? { traps: item.traps } : {})
            }))
          } : {})
        };
        let ok = false;
        let data = null;
        if (useViewerBridge) {
          const bridged = await callApiViaViewer('diagnose', bodyPayload);
          ok = bridged.ok;
          data = bridged.data;
        } else {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload),
            signal: AbortSignal.timeout(45000)
          });
          ok = res.ok;
          data = await res.json().catch(() => null);
        }
        if (!ok || !data?.success || !data?.diagnosis) {
          throw new Error(data?.error || 'AI 诊断服务暂时不可用');
        }
        const target = state.history[historyIndex];
        if (target && target.date === entry.date) {
          target.aiDiagnosis = {
            summary: String(data.diagnosis.summary || ''),
            actions: Array.isArray(data.diagnosis.actions) ? data.diagnosis.actions.map(String) : [],
            traps: Array.isArray(data.diagnosis.traps) ? data.diagnosis.traps.map(String) : [],
            generatedAt: String(data.diagnosis.generatedAt || new Date().toISOString())
          };
          save();
        }
        diagnoseBusy = false;
        if (reportDialog.open && activeReportIndex === historyIndex) renderReportModal();
      } catch (err) {
        diagnoseBusy = false;
        btn.disabled = false;
        btn.textContent = entry.aiDiagnosis ? '重新诊断' : 'AI 深度诊断';
        statusNode.hidden = false;
        statusNode.className = 'diag-status is-error';
        statusNode.textContent = err instanceof Error && err.message ? err.message : 'AI 诊断失败，请稍后重试';
      }
    }

    async function triggerWrongVariantMock(wrongIds, btn, statusNode) {
      const mockUrl = useViewerBridge ? null : resolveApiUrl('/api/papers/mock');
      if (!useViewerBridge && !mockUrl) {
        statusNode.hidden = false;
        statusNode.className = 'diag-status is-error';
        statusNode.textContent = offlineNotice('错题变式卷生成');
        return;
      }
      mockAbort?.abort();
      const controller = new AbortController();
      mockAbort = controller;
      btn.disabled = true;
      btn.textContent = '提交中…';
      statusNode.hidden = false;
      statusNode.className = 'diag-status';
      statusNode.textContent = '正在创建错题变式卷任务…';
      const makeNavAction = (label, href, onBridge) => {
        if (useViewerBridge) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn-link';
          b.style.cssText = 'border:0;background:none;padding:0;color:var(--accent);font:inherit;font-weight:600;cursor:pointer;text-decoration:underline;';
          b.textContent = label;
          b.addEventListener('click', onBridge);
          return b;
        }
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = label;
        return a;
      };
      try {
        const mockPayload = { sourcePaperId: paperData.id, wrongQuestionIds: wrongIds };
        let ok = false;
        let data = null;
        if (useViewerBridge) {
          const bridged = await callApiViaViewer('mock', mockPayload, controller.signal);
          ok = bridged.ok;
          data = bridged.data;
        } else {
          const res = await fetch(mockUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(mockPayload),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
          });
          ok = res.ok;
          data = await res.json().catch(() => null);
        }
        if (!ok || !data?.success || !data?.jobId) {
          throw new Error(data?.error || '启动错题变式卷失败');
        }
        const jobId = data.jobId;
        btn.textContent = '生成中…';
        statusNode.replaceChildren(document.createTextNode('已提交任务，正在生成… '));
        const homeLink = makeNavAction('返回首页查看', resolveApiUrl('/') || '/', () => notifyParent('TPAPER_NAVIGATE_HOME'));
        statusNode.append(homeLink);

        const statusUrl = useViewerBridge ? null : resolveApiUrl('/api/papers/status/' + encodeURIComponent(jobId));
        for (let i = 0; i < 120 && !controller.signal.aborted; i++) {
          await new Promise(r => setTimeout(r, 2500));
          if (controller.signal.aborted) return;
          let pollData = null;
          if (useViewerBridge) {
            const bridged = await callApiViaViewer('status', { jobId }, controller.signal).catch(() => null);
            if (!bridged || !bridged.ok) continue;
            pollData = bridged.data;
          } else {
            const pollRes = await fetch(statusUrl, { cache: 'no-store', signal: controller.signal }).catch(() => null);
            if (!pollRes || !pollRes.ok) continue;
            pollData = await pollRes.json().catch(() => null);
          }
          const job = pollData?.job;
          if (!job) continue;
          if (job.status === 'failed') throw new Error(job.error || '变式卷生成失败');
          if (job.status === 'ready' && (job.paperId || job.paper?.id)) {
            const newId = job.paperId || job.paper.id;
            btn.disabled = false;
            btn.textContent = '一键出错题变式卷';
            statusNode.replaceChildren(document.createTextNode('错题变式卷已就绪 · '));
            const openLink = makeNavAction(
              '立即打开作答',
              resolveApiUrl('/p/' + encodeURIComponent(newId)) || ('/p/' + encodeURIComponent(newId)),
              () => notifyParent('TPAPER_NAVIGATE_PAPER', { paperId: newId })
            );
            statusNode.append(openLink);
            return;
          }
          const pct = typeof job.progressPercent === 'number' ? Math.min(99, Math.round(job.progressPercent)) + '% ' : '';
          statusNode.replaceChildren(document.createTextNode('生成中 ' + pct + (job.liveActivity || '') + ' '));
          statusNode.append(homeLink);
        }
        btn.disabled = false;
        btn.textContent = '一键出错题变式卷';
      } catch (err) {
        if (controller.signal.aborted) return;
        btn.disabled = false;
        btn.textContent = '一键出错题变式卷';
        statusNode.hidden = false;
        statusNode.className = 'diag-status is-error';
        statusNode.textContent = err instanceof Error && err.message ? err.message : '生成错题变式卷失败';
      }
    }

    function drawRoundRect(ctx, x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    function wrapCanvasText(ctx, text, maxWidth, maxLines) {
      const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
      const lines = [];
      let current = '';
      for (const ch of chars) {
        const next = current + ch;
        if (ctx.measureText(next).width > maxWidth && current) {
          lines.push(current);
          current = ch;
          if (lines.length === maxLines) break;
        } else {
          current = next;
        }
      }
      if (lines.length < maxLines && current) lines.push(current);
      if (lines.length === maxLines && chars.length > lines.join('').length) {
        lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…';
      }
      return lines;
    }

    function downloadReportPoster(entry, detail) {
      const W = 1080;
      const H = 1920;
      const pad = 80;
      const cw = W - pad * 2;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.04)';
      ctx.lineWidth = 1;
      for (let x = 0; x <= W; x += 36) {
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
      }
      for (let y = 0; y <= H; y += 36) {
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
      }

      ctx.fillStyle = '#0F172A';
      ctx.font = 'italic 700 44px Georgia, "Times New Roman", serif';
      ctx.fillText('TransPaper', pad, 132);

      const d = new Date(entry.date);
      const dateStr = Number.isNaN(d.getTime()) ? '' :
        d.getFullYear() + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0');
      ctx.fillStyle = '#64748B';
      ctx.font = '600 26px ui-monospace, SFMono-Regular, monospace';
      const tagStr = (entry.mode === 'practice' ? 'PRACTICE' : 'MOCK EXAM') + (dateStr ? ' · ' + dateStr : '');
      ctx.textAlign = 'right';
      ctx.fillText(tagStr, W - pad, 128);
      ctx.textAlign = 'left';

      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(pad, 172, cw, 2);

      let y = 236;
      if (paperData.subject) {
        ctx.font = '600 26px system-ui, -apple-system, "PingFang SC", sans-serif';
        const sw = ctx.measureText(paperData.subject).width + 40;
        drawRoundRect(ctx, pad, y - 34, sw, 48, 12);
        ctx.fillStyle = '#EFF6FF';
        ctx.fill();
        ctx.strokeStyle = '#BFDBFE';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#2563EB';
        ctx.fillText(paperData.subject, pad + 20, y - 1);
        y += 58;
      }

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 46px system-ui, -apple-system, "PingFang SC", sans-serif';
      const titleLines = wrapCanvasText(ctx, paperData.title || 'TransPaper', cw, 3);
      for (const line of titleLines) {
        ctx.fillText(line, pad, y);
        y += 64;
      }

      y += 28;
      const cardH = 390;
      drawRoundRect(ctx, pad, y, cw, cardH, 28);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 2;
      ctx.stroke();

      const scoreText = String(roundScore(entry.score));
      const totalText = '/ ' + roundScore(entry.total) + ' 分';
      ctx.fillStyle = '#0F172A';
      ctx.font = '800 148px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.fillText(scoreText, pad + 54, y + 178);
      const swNum = ctx.measureText(scoreText).width;
      ctx.fillStyle = '#64748B';
      ctx.font = '600 42px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.fillText(totalText, pad + 72 + swNum, y + 172);

      const delta = computePredictionDelta(entry.predictedScore, entry.score);
      if (delta) {
        const bg = delta.status === 'exact' ? '#ECFDF5' : delta.status === 'over' ? '#FEF2F2' : '#EFF6FF';
        const bd = delta.status === 'exact' ? '#A7F3D0' : delta.status === 'over' ? '#FECACA' : '#BFDBFE';
        const fg = delta.status === 'exact' ? '#065F46' : delta.status === 'over' ? '#B91C1C' : '#1D4ED8';
        ctx.font = '600 28px system-ui, -apple-system, "PingFang SC", sans-serif';
        const pw = ctx.measureText(delta.text).width + 44;
        drawRoundRect(ctx, pad + 54, y + 206, pw, 52, 26);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.strokeStyle = bd;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.fillText(delta.text, pad + 76, y + 241);
      }

      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(pad + 54, y + 286, cw - 108, 1.5);

      const acc = entry.total > 0 ? Math.round(Math.max(0, Math.min(1, entry.score / entry.total)) * 100) : 0;
      const metrics = [
        ['得分率', acc + '%'],
        ['用时', formatTime(entry.durationSec)],
        ['失分题', detail.wrongList.length + ' 题']
      ];
      const colW = (cw - 108) / 3;
      metrics.forEach(([k, v], i) => {
        const mx = pad + 54 + colW * i;
        ctx.fillStyle = '#64748B';
        ctx.font = '500 24px system-ui, -apple-system, "PingFang SC", sans-serif';
        ctx.fillText(k, mx, y + 324);
        ctx.fillStyle = '#0F172A';
        ctx.font = '700 32px system-ui, -apple-system, "PingFang SC", sans-serif';
        ctx.fillText(v, mx, y + 362);
      });

      if (state.wrong.length === 0 || state.resolvedWrong.length > 0) {
        const cleared = state.wrong.length === 0;
        ctx.save();
        ctx.translate(W - pad - 148, y + 112);
        ctx.rotate(-0.18);
        drawRoundRect(ctx, -116, -46, 232, 92, 14);
        ctx.fillStyle = cleared ? 'rgba(236, 253, 245, 0.92)' : 'rgba(248, 250, 252, 0.92)';
        ctx.fill();
        ctx.strokeStyle = cleared ? '#059669' : '#2563EB';
        ctx.lineWidth = 4;
        ctx.stroke();
        drawRoundRect(ctx, -108, -38, 216, 76, 10);
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = cleared ? '#065F46' : '#1D4ED8';
        ctx.textAlign = 'center';
        ctx.font = '800 30px system-ui, -apple-system, "PingFang SC", sans-serif';
        ctx.fillText(cleared ? '错题已清零' : '已封堵 ' + state.resolvedWrong.length + ' 题', 0, -2);
        ctx.font = '700 18px ui-monospace, monospace';
        ctx.fillText(cleared ? 'CLEARED' : 'RESOLVED', 0, 25);
        ctx.restore();
        ctx.textAlign = 'left';
      }

      y += cardH + 74;
      const breakdown = buildTypeBreakdown(entry.typeStats).slice(0, 4);
      if (breakdown.length > 0) {
        ctx.fillStyle = '#475569';
        ctx.font = '700 28px system-ui, -apple-system, "PingFang SC", sans-serif';
        ctx.fillText('题型得分分布', pad, y);
        y += 46;
        for (const row of breakdown) {
          ctx.fillStyle = '#0F172A';
          ctx.font = '700 30px system-ui, -apple-system, "PingFang SC", sans-serif';
          ctx.fillText(row.label, pad, y);
          ctx.textAlign = 'right';
          ctx.fillStyle = '#475569';
          ctx.font = '600 28px ui-monospace, SFMono-Regular, monospace';
          const rightLabel = row.earned + '/' + row.total + (row.lost > 0 ? ' (-' + row.lost + ')' : '') + ' · ' + Math.round(row.rate * 100) + '%';
          ctx.fillText(rightLabel, W - pad, y);
          ctx.textAlign = 'left';
          y += 20;
          drawRoundRect(ctx, pad, y, cw, 20, 10);
          ctx.fillStyle = '#E2E8F0';
          ctx.fill();
          const fillW = Math.max(row.rate > 0 ? 20 : 0, Math.round(cw * row.rate));
          if (fillW > 0) {
            drawRoundRect(ctx, pad, y, fillW, 20, 10);
            ctx.fillStyle = row.rate >= 0.8 ? '#059669' : row.rate >= 0.6 ? '#2563EB' : '#DC2626';
            ctx.fill();
          }
          y += 82;
        }
      }

      if (entry.aiDiagnosis?.summary && y < 1520) {
        y += 16;
        ctx.font = '500 28px system-ui, -apple-system, "PingFang SC", sans-serif';
        const lines = wrapCanvasText(ctx, entry.aiDiagnosis.summary, cw - 72, 3);
        const boxH = 56 + lines.length * 44;
        drawRoundRect(ctx, pad, y, cw, boxH, 20);
        ctx.fillStyle = '#F8FAFC';
        ctx.fill();
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        drawRoundRect(ctx, pad, y, 10, boxH, 5);
        ctx.fillStyle = '#2563EB';
        ctx.fill();
        ctx.fillStyle = '#0F172A';
        lines.forEach((line, idx) => {
          ctx.fillText(line, pad + 38, y + 52 + idx * 44);
        });
      }

      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(pad, H - 140, cw, 2);
      ctx.fillStyle = '#2563EB';
      drawRoundRect(ctx, pad, H - 102, 16, 16, 4);
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.font = '600 26px Georgia, "Times New Roman", serif';
      ctx.fillText('TransPaper', pad + 30, H - 86);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 24px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.fillText('交互式考情战报', W - pad, H - 86);
      ctx.textAlign = 'left';

      const fileName = (String(paperData.id || 'tpaper').replace(/[^a-zA-Z0-9_-]+/g, '-')) + '-report.png';
      const triggerLink = href => {
        const a = document.createElement('a');
        a.href = href;
        a.download = fileName;
        a.click();
      };
      if (window.location.origin === 'null') {
        const dataUrl = canvas.toDataURL('image/png');
        triggerLink(dataUrl);
        const img = document.createElement('img');
        img.src = dataUrl;
        img.alt = '考情战报图';
        img.className = 'poster-preview-img';
        el('figureDialogContent').replaceChildren(img);
        if (!figureDialog.open) figureDialog.showModal();
        showToast('已生成战报图，可右键或长按保存');
        return;
      }
      if (canvas.toBlob) {
        canvas.toBlob(blob => {
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          triggerLink(url);
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          showToast('战报图已导出');
        }, 'image/png');
      } else {
        triggerLink(canvas.toDataURL('image/png'));
        showToast('战报图已导出');
      }
    }

    function visibleIndices() {
      return reviewQueue ?? allIndices;
    }

    function paintIndex() {
      const showWrong = mode === 'practice' || Boolean(state.result);
      jumps.forEach((jump, index) => {
        const id = Number(questions[index].id);
        const wrong = state.wrong.includes(id);
        jump.hidden = reviewQueue !== null && !reviewQueue.includes(index);
        jump.classList.toggle('wrong', showWrong && wrong);
        jump.classList.toggle('starred', state.stars.includes(id));
        jump.classList.toggle('guessed', state.guessed.includes(id));
        jump.classList.toggle('resolved', showWrong && !wrong && state.resolvedWrong.includes(id));
        jump.classList.toggle('answered', hasAnswer(state[mode][id]));
        jump.setAttribute('aria-current', String(index === activeIndex));
      });
    }

    function updateNavigation() {
      const visible = visibleIndices();
      if (!visible.includes(activeIndex)) activeIndex = visible[0] ?? -1;
      cards.forEach((card, index) => {
        card.hidden = !visible.includes(index);
        card.classList.toggle('active', index === activeIndex);
      });
      const position = visible.indexOf(activeIndex);
      el('mobileQuestionPosition').textContent = '答题卡 ' + (activeIndex + 1) + '/' + questions.length;
      el('prevQuestion').disabled = position <= 0;
      el('nextQuestion').disabled = position < 0 || position === visible.length - 1;
      el('emptyFilter').hidden = reviewQueue === null || visible.length > 0;
      el('wrongFilter').hidden = mode === 'exam' && !state.result;
      el('wrongFilter').setAttribute('aria-pressed', String(reviewQueue !== null));
      paintIndex();
    }

    function showQuestion(index, focus = true) {
      const previous = activeIndex;
      activeIndex = index;
      updateNavigation();
      const card = cards[activeIndex];
      if (!card) return;
      cards[previous]?.classList.remove('question-enter');
      card.style.setProperty('--question-offset', activeIndex < previous ? '-12px' : '12px');
      card.classList.remove('question-enter');
      requestAnimationFrame(() => {
        if (card === cards[activeIndex]) card.classList.add('question-enter');
      });
      if (mobile.matches) questionArea.scrollTop = 0;
      else card.scrollIntoView({ block: 'start', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
      if (focus) card.focus({ preventScroll: true });
    }

    function startQuestions() {
      document.body.classList.add('in-question');
      if (mode === 'exam') startExam();
      refresh();
      if (mode === 'exam' && state.result) {
        questionArea.scrollTop = 0;
        el('scoreBanner').focus({ preventScroll: true });
      } else {
        showQuestion(activeIndex);
      }
    }

    function showPortal() {
      closeDrawer(false);
      reviewQueue = null;
      document.body.classList.remove('in-question');
      updateNavigation();
      el('startQuestions').focus();
    }

    function stepQuestion(direction) {
      const indices = visibleIndices();
      const index = indices[indices.indexOf(activeIndex) + direction];
      if (index !== undefined && index !== activeIndex) showQuestion(index);
    }

    function jumpToQuestion(index) {
      if (mobile.matches) closeDrawer(false);
      document.body.classList.add('in-question');
      if (mode === 'exam') startExam();
      refresh();
      showQuestion(index);
    }

    function wrongIndices() {
      return allIndices.filter(index => state.wrong.includes(Number(questions[index].id)));
    }

    function toggleWrongFilter() {
      if (mode === 'exam' && !state.result) return;
      reviewQueue = reviewQueue === null ? wrongIndices() : null;
      updateNavigation();
    }

    function reviewWrong() {
      setMode('practice');
      reviewQueue = wrongIndices();
      startQuestions();
    }

    function closeDrawer(restoreFocus = true) {
      if (drawer.hidden) return;
      drawer.hidden = true;
      syncDrawer();
      if (restoreFocus) drawerOpener?.focus();
      drawerOpener = null;
    }

    function syncDrawer() {
      const open = !drawer.hidden;
      const modal = open && mobile.matches;
      workspace.classList.toggle('drawer-open', open && !mobile.matches);
      document.body.classList.toggle('drawer-visible', modal);
      el('paperHeader').inert = modal;
      el('portal').inert = modal;
      workspace.inert = modal;
      drawer.setAttribute('role', mobile.matches ? 'dialog' : 'complementary');
      if (modal) drawer.setAttribute('aria-modal', 'true');
      else drawer.removeAttribute('aria-modal');
      document.querySelectorAll('[aria-controls="questionDrawer"]').forEach(button => {
        button.setAttribute('aria-expanded', String(open));
      });
    }

    function toggleDrawer(button) {
      if (!drawer.hidden) return closeDrawer();
      drawerOpener = button;
      drawer.hidden = false;
      syncDrawer();
      el('closeDrawer').focus();
    }

    function layoutDrawer() {
      if (mobile.matches) workspace.after(drawer);
      else workspace.append(drawer);
      syncDrawer();
    }

    function enhanceCodeBlocks(root = document) {
      for (const wrap of root.querySelectorAll('.tp-code-wrap')) {
        if (wrap.dataset.codeEnhanced || wrap.closest('.option-label')) continue;
        const pre = wrap.querySelector('.tp-code-block');
        if (!pre) continue;
        wrap.dataset.codeEnhanced = '1';
        const raw = (pre.textContent || '').replace(/\r\n?/g, '\n');
        const lines = raw.split('\n');
        const maxLine = lines.reduce((m, line) => Math.max(m, line.length), 0);
        if (lines.length < 2 && maxLine <= 38) continue;

        const bar = document.createElement('div');
        bar.className = 'tp-code-bar';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.setAttribute('aria-pressed', 'false');
        toggleBtn.textContent = '横滑';
        toggleBtn.addEventListener('click', () => {
          const nowrap = pre.classList.toggle('tp-code-block--nowrap');
          toggleBtn.setAttribute('aria-pressed', String(nowrap));
          toggleBtn.textContent = nowrap ? '折行' : '横滑';
        });
        bar.append(toggleBtn);

        if (lines.length >= 4 || raw.length >= 120) {
          const fullBtn = document.createElement('button');
          fullBtn.type = 'button';
          fullBtn.textContent = '全屏';
          fullBtn.addEventListener('click', () => {
            if (figureDialog.open) return;
            const clone = wrap.cloneNode(true);
            delete clone.dataset.codeEnhanced;
            const clonePre = clone.querySelector('.tp-code-block');
            const cloneBar = clone.querySelector('.tp-code-bar');
            if (clonePre && cloneBar) {
              cloneBar.replaceChildren();
              const modalToggle = document.createElement('button');
              modalToggle.type = 'button';
              const syncModalLabel = () => {
                const nowrap = clonePre.classList.contains('tp-code-block--nowrap');
                modalToggle.setAttribute('aria-pressed', String(nowrap));
                modalToggle.textContent = nowrap ? '折行' : '横滑';
              };
              syncModalLabel();
              modalToggle.addEventListener('click', () => {
                clonePre.classList.toggle('tp-code-block--nowrap');
                syncModalLabel();
              });
              cloneBar.append(modalToggle);
            }
            el('figureDialogContent').replaceChildren(clone);
            figureDialog.showModal();
          });
          bar.append(fullBtn);
        }

        wrap.prepend(bar);
      }
    }

    function createCloseSvg() {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'tp-icon');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.8');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'm6 6 12 12M18 6 6 18');
      svg.append(path);
      return svg;
    }

    let openReportBtn = null;
    let practiceDoneBar = null;
    let toastEl = null;
    let predictDialog = null;
    let reportDialog = null;

    function mountDiagnosticUi() {
      questions.forEach((q, idx) => {
        const id = Number(q.id);
        const star = el('star-' + id);
        if (star && !el('guess-' + id)) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'guess-btn';
          btn.id = 'guess-' + id;
          btn.setAttribute('aria-pressed', 'false');
          btn.setAttribute('aria-label', '标记第 ' + (idx + 1) + ' 题为蒙的');
          btn.textContent = '蒙的';
          btn.addEventListener('click', () => toggleGuess(id));
          star.after(btn);
        }
      });

      const portalActions = el('portal')?.querySelector('.portal-actions');
      if (portalActions) {
        openReportBtn = document.createElement('button');
        openReportBtn.type = 'button';
        openReportBtn.id = 'openReportBtn';
        openReportBtn.hidden = true;
        openReportBtn.textContent = '诊断报告';
        openReportBtn.addEventListener('click', () => {
          if (mode === 'practice' && countAnswered('practice') === questions.length && questions.length > 0) {
            const idx = recordPracticeHistory();
            openReportModal(idx);
          } else {
            openReportModal();
          }
        });
        portalActions.append(openReportBtn);
      }

      const banner = el('scoreBanner');
      if (banner) {
        const actions = document.createElement('div');
        actions.className = 'banner-actions';
        const viewBtn = document.createElement('button');
        viewBtn.type = 'button';
        viewBtn.className = 'primary';
        viewBtn.textContent = '查看诊断报告';
        viewBtn.addEventListener('click', () => openReportModal());
        const againBtn = document.createElement('button');
        againBtn.type = 'button';
        againBtn.textContent = '再考一次';
        againBtn.addEventListener('click', retakeExam);
        actions.append(viewBtn, againBtn);
        banner.append(actions);

        practiceDoneBar = document.createElement('div');
        practiceDoneBar.id = 'practiceDoneBar';
        practiceDoneBar.className = 'practice-done-bar';
        practiceDoneBar.hidden = true;
        const label = document.createElement('span');
        label.textContent = '已完成全部题目';
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'primary';
        openBtn.textContent = '查看诊断报告';
        openBtn.addEventListener('click', () => {
          const idx = recordPracticeHistory();
          openReportModal(idx);
        });
        practiceDoneBar.append(label, openBtn);
        banner.after(practiceDoneBar);
      }

      toastEl = document.createElement('div');
      toastEl.className = 'tp-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      toastEl.hidden = true;
      document.body.append(toastEl);

      predictDialog = document.createElement('dialog');
      predictDialog.className = 'tp-dialog';
      predictDialog.id = 'predictDialog';
      predictDialog.setAttribute('aria-label', '交卷前预估得分');
      const pHead = document.createElement('div');
      pHead.className = 'tp-dialog-head';
      const pTitle = document.createElement('h2');
      pTitle.textContent = '预估本次得分';
      const pClose = document.createElement('button');
      pClose.type = 'button';
      pClose.className = 'tp-dialog-close';
      pClose.setAttribute('aria-label', '取消交卷');
      pClose.append(createCloseSvg());
      pClose.addEventListener('click', () => predictDialog.close());
      pHead.append(pTitle, pClose);

      const pBody = document.createElement('div');
      pBody.className = 'tp-dialog-body';
      const readout = document.createElement('div');
      readout.className = 'predict-readout';
      const pVal = document.createElement('strong');
      pVal.id = 'predictValue';
      pVal.textContent = '0';
      const pMax = document.createElement('span');
      pMax.id = 'predictMax';
      pMax.textContent = '/ ' + maxScore + ' 分';
      readout.append(pVal, pMax);

      const sliderWrap = document.createElement('div');
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.id = 'predictSlider';
      slider.className = 'predict-slider';
      slider.setAttribute('aria-label', '预估分数');
      slider.addEventListener('input', () => { pVal.textContent = slider.value; });
      const ticks = document.createElement('div');
      ticks.className = 'predict-ticks';
      const t0 = document.createElement('span'); t0.textContent = '0';
      const tm = document.createElement('span'); tm.id = 'predictTickMid'; tm.textContent = String(Math.round(maxScore * 0.6));
      const tx = document.createElement('span'); tx.id = 'predictTickMax'; tx.textContent = String(maxScore);
      ticks.append(t0, tm, tx);
      sliderWrap.append(slider, ticks);

      const pActions = document.createElement('div');
      pActions.className = 'predict-actions';
      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.textContent = '跳过预测直接交卷';
      skipBtn.addEventListener('click', () => {
        predictDialog.close();
        void submitTest({ bypassPrediction: true });
      });
      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = 'primary';
      lockBtn.textContent = '锁定预估并交卷';
      lockBtn.addEventListener('click', () => {
        const val = Number(slider.value);
        predictDialog.close();
        void submitTest({ bypassPrediction: true, predictedScore: val });
      });
      pActions.append(skipBtn, lockBtn);
      pBody.append(readout, sliderWrap, pActions);
      predictDialog.append(pHead, pBody);
      predictDialog.addEventListener('click', event => {
        if (event.target === predictDialog) predictDialog.close();
      });
      document.body.append(predictDialog);

      reportDialog = document.createElement('dialog');
      reportDialog.className = 'tp-dialog tp-dialog--report';
      reportDialog.id = 'reportDialog';
      reportDialog.setAttribute('aria-label', '考情诊断报告');
      const rHead = document.createElement('div');
      rHead.className = 'tp-dialog-head';
      const rTitle = document.createElement('h2');
      rTitle.textContent = '诊断报告';
      const rClose = document.createElement('button');
      rClose.type = 'button';
      rClose.className = 'tp-dialog-close';
      rClose.setAttribute('aria-label', '关闭诊断报告');
      rClose.append(createCloseSvg());
      rClose.addEventListener('click', () => reportDialog.close());
      rHead.append(rTitle, rClose);
      const rBody = document.createElement('div');
      rBody.className = 'tp-dialog-body';
      rBody.id = 'reportDialogBody';
      reportDialog.append(rHead, rBody);
      reportDialog.addEventListener('click', event => {
        if (event.target === reportDialog) reportDialog.close();
      });
      document.body.append(reportDialog);
    }

    const figureDialog = el('figureDialog');
    questionArea.addEventListener('click', event => {
      const figure = event.target.closest('.figure-card');
      if (!figure || figureDialog.open) return;
      const nodes = [...figure.querySelectorAll('.figure-svg, .figure-caption')];
      el('figureDialogContent').replaceChildren(...nodes.map(node => node.cloneNode(true)));
      figureDialog.showModal();
    });
    figureDialog.addEventListener('click', event => {
      if (event.target === figureDialog) figureDialog.close();
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !figureDialog.open && !predictDialog?.open && !reportDialog?.open) closeDrawer();
      if (event.key !== 'Tab' || drawer.hidden || !mobile.matches) return;
      const buttons = [...drawer.querySelectorAll('button:not([hidden]):not(:disabled)')];
      const first = buttons[0];
      const last = buttons.at(-1);
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    });

    let swipeStart;
    questionArea.addEventListener('touchstart', event => {
      const target = event.target;
      const codePre = target.closest('.tp-code-block, pre');
      const blockedByCode = Boolean(codePre && codePre.scrollWidth > codePre.clientWidth + 2);
      swipeStart = mobile.matches && event.touches.length === 1 && !blockedByCode &&
        !target.closest('button, input, textarea, label, .formula-box, .katex, .figure-card, table') ? event.touches[0] : null;
    }, { passive: true });
    questionArea.addEventListener('touchend', event => {
      if (!swipeStart || event.touches.length) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - swipeStart.clientX;
      const dy = touch.clientY - swipeStart.clientY;
      swipeStart = null;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) stepQuestion(dx < 0 ? 1 : -1);
    }, { passive: true });
    questionArea.addEventListener('touchcancel', () => { swipeStart = null; });

    const handle = el('drawerHandle');
    let dragStart;
    handle.addEventListener('pointerdown', event => {
      dragStart = event.clientY;
      handle.setPointerCapture(event.pointerId);
      drawer.classList.add('dragging');
    });
    handle.addEventListener('pointermove', event => {
      if (dragStart === undefined) return;
      drawer.style.setProperty('--drag-offset', Math.max(0, event.clientY - dragStart) + 'px');
    });
    function endDrag(event) {
      if (dragStart !== undefined && event.type === 'pointerup' && event.clientY - dragStart > 65) closeDrawer();
      dragStart = undefined;
      drawer.classList.remove('dragging');
      drawer.style.removeProperty('--drag-offset');
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);

    mobile.addEventListener('change', () => {
      layoutDrawer();
      if (!mobile.matches && mode === 'exam') startExam();
      refresh();
    });
    window.addEventListener('pagehide', () => mockAbort?.abort());
    mountDiagnosticUi();
    layoutDrawer();
    enhanceCodeBlocks();
    if (!useViewerBridge) {
      try { restore(localStorage.getItem(storageKey)); } catch {}
    }
    notifyParent('TPAPER_READY', { title: paperData.title });
    if (!applyPendingWrongOnly()) refresh();
    setInterval(tick, 1000);`;

const BILINGUAL_SET_LANG = "    function setLang(nextLang, persist = true) {\n      const lang = nextLang === 'en' || nextLang === 'zh' || nextLang === 'bi' ? nextLang : 'bi';\n      state.lang = lang;\n      document.body.dataset.lang = lang;\n      el('langEn')?.setAttribute('aria-pressed', String(lang === 'en'));\n      el('langZh')?.setAttribute('aria-pressed', String(lang === 'zh'));\n      el('langBi')?.setAttribute('aria-pressed', String(lang === 'bi'));\n      if (persist) save();\n    }\n\n";

export function buildStandaloneClientScript(params: {
  gradingEndpoint: string;
  parentOrigin: string;
  emojiSource: string;
  markdownCodeSource: string;
  useViewerBridge: boolean;
  hasBilingual: boolean;
  checkIconHtml: string;
  wrongIconHtml: string;
}): string {
  return SCRIPT_TEMPLATE
    .replace('__TP_GRADING_ENDPOINT__', () => params.gradingEndpoint)
    .replace('__TP_PARENT_ORIGIN__', () => params.parentOrigin)
    .replace('__TP_EMOJI__', () => params.emojiSource)
    .replace('__TP_MARKDOWN_CODE__', () => params.markdownCodeSource)
    .replace('__TP_USE_VIEWER_BRIDGE__', () => String(params.useViewerBridge))
    .replace('__TP_LANG_INIT__', () => (params.hasBilingual ? ", lang: 'bi'" : ''))
    .replace('__TP_BILINGUAL_SET_LANG__', () => (params.hasBilingual ? BILINGUAL_SET_LANG : ''))
    .replace('__TP_BILINGUAL_RESTORE_LANG__', () => (params.hasBilingual ? '        setLang(state.lang, false);\n' : ''))
    .replace('__TP_ICON_CHECK__', () => JSON.stringify(params.checkIconHtml))
    .replace('__TP_ICON_WRONG__', () => JSON.stringify(params.wrongIconHtml));
}
