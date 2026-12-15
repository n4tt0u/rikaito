/**
 * rikaito - Interactive AI-Human Dialogue Workspace
 * Frontend Application Script (v0.1)
 */

(() => {
  'use strict';

  function createImageEditor(doc, win, image, remove, showError) {
    const editor = doc.getElementById('image-editor');
    const canvas = doc.getElementById('image-overlay');
    const undo = doc.getElementById('image-undo');
    const boxes = [];
    let drag = null;

    function paint() {
      undo.disabled = remove.disabled || !boxes.length;
      image.style.visibility = boxes.length || drag ? 'hidden' : '';
      if (!boxes.length && !drag) {
        canvas.width = 0;
        return;
      }
      if (!canvas.width) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      const ctx = canvas.getContext('2d');
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(image, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      const weight = Math.max(1, Math.max(canvas.width, canvas.height) / 600);
      for (const { from, to } of drag ? [...boxes, drag] : boxes) {
        const x = from[0] * canvas.width;
        const y = from[1] * canvas.height;
        const w = to[0] * canvas.width - x;
        const h = to[1] * canvas.height - y;
        for (const [color, size] of [['#fff', 4], ['#d71936', 2]]) {
          ctx.strokeStyle = color;
          ctx.lineWidth = weight * size;
          ctx.strokeRect(x, y, w, h);
        }
      }
    }

    const point = e => win.rikaitoDraw.pointAt(canvas.getBoundingClientRect(), e.clientX, e.clientY);
    canvas.addEventListener('pointerdown', e => {
      if (remove.disabled || drag || e.button !== 0 || !image.naturalWidth) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      if (width > 8192 || height > 8192 || width * height > 16777216) {
        showError('画像は各辺8192px、合計16777216画素以下にしてください。');
        return;
      }
      const from = point(e);
      if (!from) return;
      canvas.setPointerCapture(e.pointerId);
      drag = { pointerId: e.pointerId, from, to: from };
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag || drag.pointerId !== e.pointerId) return;
      drag.to = point(e) || drag.to;
      paint();
    });
    canvas.addEventListener('pointerup', e => {
      if (!drag || drag.pointerId !== e.pointerId) return;
      const { from } = drag;
      const to = point(e);
      if (to && from[0] !== to[0] && from[1] !== to[1]) boxes.push({ from, to });
      drag = null;
      paint();
    });
    canvas.addEventListener('lostpointercapture', e => {
      if (drag && drag.pointerId === e.pointerId) {
        drag = null;
        paint();
      }
    });
    undo.addEventListener('click', () => {
      boxes.pop();
      paint();
    });

    return {
      reset(file) {
        boxes.length = 0;
        drag = null;
        editor.hidden = image.hidden = !file;
        paint();
      },
      disable(disabled) {
        remove.disabled = disabled;
        undo.disabled = disabled || !boxes.length;
        if (disabled && drag) {
          drag = null;
          paint();
        }
      },
      async png(file) {
        if (!boxes.length) return file;
        const result = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        // Canvas would silently turn APNG into a still. acTL precedes IDAT.
        const data = new DataView(await file.arrayBuffer());
        if (data.byteLength < 8 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a) {
          throw new Error('静止 PNG を指定してください。');
        }
        for (let pos = 8; pos + 8 <= data.byteLength; pos += 12 + data.getUint32(pos)) {
          const type = data.getUint32(pos + 4);
          if (type === 0x49444154) break; // IDAT
          if (type === 0x6163544c) throw new Error('静止 PNG を指定してください。'); // acTL
        }
        if (!result || result.size > 6 * 1024 * 1024) {
          throw new Error('枠を合成できません。6 MiB 以下になるよう画像を小さくしてください。');
        }
        return result;
      },
    };
  }

  // --- Monotonic Snapshot Ordering ---
  // Within the same turn_id and answer revision, state progresses monotonically:
  // awaiting_input (0) -> submitted / idle (1) -> closed (2).
  function statusRank(status) {
    switch (status) {
      case 'awaiting_input':
        return 0;
      case 'submitted':
      case 'idle':
        return 1;
      case 'closed':
        return 2;
      default:
        return 0;
    }
  }

  function normalizeStatus(status) {
    switch (status) {
      case 'idle':
      case 'submitted':
      case 'awaiting_input':
      case 'closed':
        return status;
      default:
        return 'idle';
    }
  }

  function isEditableStatus(status) {
    return status === 'awaiting_input';
  }

  function isStaleSnapshot(currentTurnId, currentStatus, nextTurnId, nextStatus) {
    if (currentTurnId === null || typeof nextTurnId !== 'number') {
      return false;
    }
    if (nextTurnId < currentTurnId) {
      return true;
    }
    if (nextTurnId === currentTurnId && statusRank(nextStatus) < statusRank(currentStatus)) {
      return true;
    }
    return false;
  }

  // Built-in quick replies shown under every question input, in this fixed order.
  // Multiple-choice and ranking questions send this label separately from the supplement.
  const DEFAULT_QUESTION_CHOICES = ['詳しく', '他の案', 'おまかせ', '無回答'];

  function isComposingEvent(e) {
    return Boolean(e && (e.isComposing || e.keyCode === 229));
  }

  function isSubmitShortcut(e) {
    return Boolean(
      e &&
        !isComposingEvent(e) &&
        e.key === 'Enter' &&
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey
    );
  }

  function isMacPlatform(nav) {
    if (!nav) return false;
    const platform =
      (nav.userAgentData && typeof nav.userAgentData.platform === 'string' && nav.userAgentData.platform) ||
      (typeof nav.platform === 'string' && nav.platform) ||
      (typeof nav.userAgent === 'string' && nav.userAgent) ||
      '';
    return /mac|iphone|ipad|ipod/i.test(platform);
  }

  function autoResizeTextarea(el) {
    if (!el || !el.style) return;
    el.style.height = 'auto';
    if (typeof el.scrollHeight === 'number' && el.scrollHeight > 0) {
      let borderHeight = 0;
      if (typeof el.offsetHeight === 'number' && typeof el.clientHeight === 'number') {
        borderHeight = Math.max(0, el.offsetHeight - el.clientHeight);
      }
      el.style.height = `${el.scrollHeight + borderHeight}px`;
    }
  }

  // Textareas expose their value with line endings normalized to LF, so option labels
  // must be normalized the same way before comparing against the current input.
  function normalizeQuickReply(value) {
    return String(value).replace(/\r\n?/g, '\n').trim();
  }

  function handleTextareaKeydown(e) {
    if (isComposingEvent(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
    }
  }

  function renderRanking(doc, card, options, onChange) {
    const group = doc.createElement('div');
    group.className = 'ranking';
    card.appendChild(group);
    let order = options;
    let confirmed = false;
    const rows = options.map((_, index) => {
      const row = doc.createElement('div');
      row.className = 'rank-row';
      const label = doc.createElement('span');
      label.className = 'rank-label';
      row.appendChild(label);
      group.appendChild(row);
      function moveButton(delta, name, arrow) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'option-btn ' + name;
        button.textContent = arrow;
        const target = index + delta;
        button.hidden = target < 0 || target >= options.length;
        button.addEventListener('click', () => {
          if (button.disabled || button.hidden) return;
          const next = order.slice();
          [next[index], next[target]] = [next[target], next[index]];
          onChange(next);
          const { up, down } = rows[target];
          const sameDirection = delta < 0 ? up : down;
          const reverse = delta < 0 ? down : up;
          (sameDirection.hidden ? reverse : sameDirection).focus();
        });
        row.appendChild(button);
        return button;
      }
      return { label, up: moveButton(-1, 'rank-up', '↑'), down: moveButton(1, 'rank-down', '↓') };
    });
    const status = doc.createElement('span');
    status.setAttribute('role', 'status');
    group.appendChild(status);
    const toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'option-btn rank-toggle';
    toggle.addEventListener('click', () => {
      if (!toggle.disabled) onChange(confirmed ? [] : options);
    });
    group.appendChild(toggle);
    return selected => {
      confirmed = selected.length > 0;
      order = confirmed ? selected : options;
      rows.forEach(({ label, up, down }, i) => {
        label.textContent = `${i + 1}位 ${order[i]}`;
        up.setAttribute('aria-label', label.textContent + ' を上へ');
        down.setAttribute('aria-label', label.textContent + ' を下へ');
      });
      toggle.textContent = confirmed ? '順位を解除' : 'この順で回答';
      status.textContent = confirmed ? '順位設定済み' : '順位未設定';
    };
  }

  function createQuestionCard(doc, q, index, saveForm, showError) {
    const text = typeof q.text === 'string' ? q.text : '';
    const options = Array.isArray(q.options) ? q.options : [];
    const card = doc.createElement('section');
    card.className = q.matrix ? 'question-card matrix-row' : 'card question-card';
    card.dataset.questionId = q.id;
    const header = doc.createElement('div');
    header.className = 'question-header';
    const badge = doc.createElement('span');
    badge.className = 'question-badge';
    badge.textContent = `Q${index + 1}`;
    header.appendChild(badge);
    const title = doc.createElement('h3');
    title.className = 'question-title';
    title.textContent = text;
    header.appendChild(title);
    card.appendChild(header);

    const input = doc.createElement('textarea');
    input.rows = 1;
    input.id = `question-input-${index}`;
    input.className = 'question-input';
    input.setAttribute('aria-label', text);
    input.autocomplete = 'off';

    const buttons = [];
    function refresh() {
      for (const { button, isActive } of buttons) {
        const active = isActive();
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      }
      autoResizeTextarea(input);
    }

    function changed() {
      refresh();
      saveForm();
    }

    function choice(label, className, isActive, toggle) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = label;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', e => {
        if (button.disabled) return;
        toggle();
        changed();
        if (e?.detail > 0) button.blur?.();
      });
      buttons.push({ button, isActive });
      return button;
    }

    function renderOptions(labels, isSelected, toggle) {
      if (!labels.length) return;
      const group = doc.createElement('div');
      group.className = 'options-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', q.matrix ? `Q${index + 1} ${text}` : `質問Q${index + 1}の選択肢`);
      if (q.rating) {
        const scale = doc.createElement('div');
        scale.className = 'rating-scale';
        scale.textContent = `1＝${q.rating[1]}、5＝${q.rating[5]}`;
        card.appendChild(scale);
        group.classList.add('rating-options');
        group.setAttribute('aria-label', text + '（' + scale.textContent + '）');
      }
      if (q.multiple) {
        const hint = doc.createElement('span');
        hint.className = 'helper-label';
        hint.textContent = '複数選択可';
        group.appendChild(hint);
      }
      for (const label of labels) {
        const button = choice(label, 'option-btn', () => isSelected(label), () => toggle(label));
        if (q.rating) button.setAttribute('aria-label', label + '点');
        group.appendChild(button);
      }
      card.appendChild(group);
    }

    function renderText() {
      function isSelected(label) {
        if (q.matrix) return input.value === label;
        const value = normalizeQuickReply(input.value);
        return value !== '' && value === normalizeQuickReply(label);
      }
      function toggle(label) {
        input.value = isSelected(label) ? '' : label;
      }
      renderOptions(q.rating ? ['1', '2', '3', '4', '5'] : options, isSelected, toggle);
      return {
        read: trim => trim && !q.matrix ? input.value.trim() : input.value,
        restore: answer => { input.value = answer ?? ''; },
        isQuick: isSelected,
        toggleQuick: toggle,
      };
    }

    function renderNumber({ unit, min, max }) {
      const range = min != null && max != null ? `${min}〜${max} ${unit}`
        : min != null ? `${min} ${unit}以上` : max != null ? `${max} ${unit}以下` : unit;
      const hint = doc.createElement('div');
      hint.id = `number-hint-${index}`;
      hint.textContent = `${range}（半角整数・符号を除き15桁まで）`;
      card.appendChild(hint);
      input.setAttribute('aria-describedby', hint.id);
      if (min != null && min >= 0) input.inputMode = 'numeric';
      let quick = null;
      input.addEventListener('input', () => { quick = null; });
      return {
        read: () => ({ value: input.value || null, unit, quick }),
        restore(answer) {
          input.value = answer.value ?? '';
          quick = answer.quick;
        },
        isQuick: label => quick === label,
        toggleQuick(label) {
          input.value = '';
          quick = quick === label ? null : label;
        },
        validate() {
          const value = input.value;
          if (!value || (/^-?[0-9]{1,15}$/.test(value)
            && (min == null || Number(value) >= min) && (max == null || Number(value) <= max))) return true;
          showError(`Q${index + 1} は ${hint.textContent} で入力してください。`);
          input.focus?.();
          return false;
        },
      };
    }

    function renderSelection() {
      input.placeholder = '補足（任意）';
      input.setAttribute('aria-label', text + ' の補足');
      let selected = new Set();
      let quick = null;
      let updateRanking;
      if (q.ranking) {
        updateRanking = renderRanking(doc, card, options, order => {
          selected = new Set(order);
          quick = null;
          updateRanking(order);
          changed();
        });
        updateRanking([]);
      } else {
        renderOptions(options, label => selected.has(label), label => {
          quick = null;
          if (!selected.delete(label)) selected.add(label);
        });
      }
      return {
        read: trim => ({
          selected: q.ranking ? Array.from(selected) : options.filter(option => selected.has(option)),
          supplement: trim ? input.value.trim() : input.value,
          quick,
        }),
        restore(answer) {
          selected = new Set(answer.selected);
          updateRanking?.(answer.selected);
          quick = answer.quick;
          input.value = answer.supplement;
        },
        isQuick: label => quick === label,
        toggleQuick(label) {
          selected.clear();
          updateRanking?.([]);
          quick = quick === label ? null : label;
        },
      };
    }

    const field = q.number ? renderNumber(q.number)
      : q.multiple || q.ranking ? renderSelection() : renderText();
    input.addEventListener('keydown', handleTextareaKeydown);
    input.addEventListener('input', changed);
    if (q.matrix) {
      input.hidden = true;
      card.appendChild(input);
    } else {
      const wrapper = doc.createElement('div');
      wrapper.className = 'question-input-wrapper';
      if (q.rating) input.hidden = wrapper.hidden = true;
      wrapper.appendChild(input);
      card.appendChild(wrapper);

      const group = doc.createElement('div');
      group.className = 'helper-group';
      const hint = doc.createElement('span');
      hint.className = 'helper-label';
      hint.textContent = '定型';
      group.appendChild(hint);
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `質問Q${index + 1}のデフォルト選択肢`);
      for (const label of DEFAULT_QUESTION_CHOICES) {
        group.appendChild(choice(label, 'helper-btn', () => field.isQuick(label), () => field.toggleQuick(label)));
      }
      card.appendChild(group);
    }

    return {
      card,
      id: q.id,
      read: field.read,
      validate: field.validate,
      restore(answer) {
        field.restore(answer);
        refresh();
      },
    };
  }

  function createApp(env) {
    const doc = env.document;
    const win = env.window;
    const nav = env.navigator || (win && win.navigator) || null;
    const fetchFn = env.fetch;
    const EventSourceCtor = env.EventSource;
    const theme = (win.rikaitoTheme || require('./theme.js')).createTheme(env);
    const history = win.rikaitoHistory || require('./history.js');

    // SSE replaces the answer identity. Each POST retains the identity it started with.
    let currentAnswer = { session_id: null, turn_id: null, answer_revision: 0 };
    let submission = null;
    let pendingCorrection = null;

    function isCurrentAnswer(target) {
      return target != null && target.session_id === currentAnswer.session_id &&
        target.turn_id === currentAnswer.turn_id &&
        (target.answer_revision ?? 0) === currentAnswer.answer_revision;
    }

    const draftKey = 'rikaito.draft';
    let draft = null;

    function discardDraft() {
      draft = null;
      try { win.sessionStorage?.removeItem(draftKey); } catch {}
    }

    const previousDrafts = doc.getElementById('previous-drafts');

    // Keep another tab's submission authoritative, without mapping old anchors to new text.
    function keepLocalDraft(saved, image, pending, carryTo) {
      if (!saved || !previousDrafts) return;
      const { answers, note, page } = saved;
      const comments = saved.comments?.filter(([, text]) => text.trim());
      if (!answers?.length && !note && !comments?.length && !page?.shapes?.length && !image) return;
      const details = doc.createElement('details');
      details.className = 'card';
      const summary = doc.createElement('summary');
      summary.textContent = `画面が更新されました。ターン ${saved.turn_id} の下書きを確認（再読み込みで消えます）`;
      details.appendChild(summary);
      const text = doc.createElement('pre');
      text.style.overflow = 'auto';
      text.textContent = JSON.stringify({ answers, note, comments, page }, null, 2);
      details.appendChild(text);
      if (image) {
        const button = doc.createElement('button');
        button.textContent = '添付画像を保存';
        // Capture the marked canvas before the new turn resets the editor.
        let download = image;
        button.disabled = true;
        imageEditor.png(image).then(png => {
          download = png;
        }).catch(() => {
          button.textContent = '枠を合成できませんでした。元画像を保存';
        }).finally(() => { button.disabled = false; });
        button.onclick = () => {
          const link = doc.createElement('a');
          link.href = URL.createObjectURL(download);
          link.download = image.name || 'draft.png';
          link.click();
          win.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        };
        details.appendChild(button);
      }
      function show() {
        previousDrafts.appendChild(details);
        previousDrafts.classList.remove('hidden');
      }
      // SSE can lock the form before POST tells us which tab won.
      if (!pending) return show();
      pending.recover = () => {
        show();
        // Only restore into an untouched section update that skipped submitted.
        if (isCurrentAnswer(carryTo) && draft && !draft.answers &&
            !isCurrentAnswer(submission) && answers) {
          saveDraft({ answers, note });
          fillForm(new Map(answers), note);
        }
      };
    }

    function startDraft(updatedFrom) {
      let saved;
      try { saved = JSON.parse(win.sessionStorage?.getItem(draftKey) ?? 'null'); } catch {}
      const old = draft ?? saved;
      if (isCurrentAnswer(old)) {
        draft = old;
        return;
      }
      const carry = old && old.session_id === currentAnswer.session_id && old.turn_id === updatedFrom;
      if (carry) keepLocalDraft(old, imageFile);
      discardDraft();
      draft = { ...currentAnswer };
      if (carry) saveDraft({ answers: old.answers, note: old.note });
    }

    function saveDraft(changes) {
      if (!draft) return;
      Object.assign(draft, changes);
      try {
        win.sessionStorage?.setItem(draftKey, JSON.stringify(draft));
      } catch {
        // Do not resurrect an older version after a quota failure.
        try { win.sessionStorage?.removeItem(draftKey); } catch {}
      }
    }

    let fields = [];
    function readAnswers(forSubmit) {
      return fields.map(field => [field.id, field.read(forSubmit)]);
    }

    function saveForm() {
      if (!draft) return;
      const answers = readAnswers(false);
      saveDraft({ answers, note: noteInputEl?.value ?? '' });
    }

    const actions = doc.getElementById('answer-actions');
    const keepImage = doc.getElementById('keep-image');
    const correction = doc.getElementById('correction');
    const withdraw = doc.getElementById('withdraw');
    const correct = doc.getElementById('correct');

    function keepCorrection(turn, message, text) {
      if (!previousDrafts) return;
      const item = doc.createElement('p');
      item.className = 'card history-note-text';
      item.textContent = 'ターン ' + turn + ' の' + message + '　' + text;
      previousDrafts.appendChild(item);
      previousDrafts.classList.remove('hidden');
    }

    async function reviseAnswer(button) {
      if (button.disabled) return;
      const target = { ...currentAnswer };
      if (button === correct) {
        target.correction = correction.value;
        if (!target.correction.trim()) return showError('訂正文を入力してください。');
        pendingCorrection = target;
      }
      button.disabled = true;
      try {
        const result = await fetchFn(button === correct ? '/api/correct' : '/api/withdraw', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rikaito-Request': '1' },
          body: JSON.stringify(target),
        });
        if (!result.ok) throw new Error((await result.json()).error);
        if (isCurrentAnswer(target) && correction.value === target.correction) correction.value = '';
      } catch (error) {
        if (target.correction && (!isCurrentAnswer(target) || currentStatus === 'closed')) {
          if (currentAnswer.session_id === target.session_id) {
            keepCorrection(target.turn_id, '訂正の送信を確認できませんでした。', target.correction);
          }
        } else if (isCurrentAnswer(target)) {
          showError(error.message || '送信できませんでした。');
        }
      } finally {
        if (pendingCorrection === target) pendingCorrection = null;
        if (isCurrentAnswer(target)) button.disabled = false;
      }
    }
    keepImage?.addEventListener('change', () => saveDraft({ keep_image: keepImage.checked }));
    withdraw?.addEventListener('click', () => reviseAnswer(withdraw));
    correct?.addEventListener('click', () => reviseAnswer(correct));

    function updateAnswerActions(snapshot, changed) {
      if (!actions) return;
      if (changed || snapshot.status !== 'submitted' || !snapshot.answer_delivered) {
        const text = correction.value;
        // The POST handler recovers its own text on failure. Keep any later edits here.
        const sending = isCurrentAnswer(pendingCorrection) && text === pendingCorrection.correction;
        if (text?.trim() && !sending && currentAnswer.turn_id !== null) {
          keepCorrection(currentAnswer.turn_id, '未送信の訂正（再読み込みで消えます）', text);
        }
        correction.value = '';
      }
      if (changed) {
        pendingCorrection = null;
        withdraw.disabled = correct.disabled = false;
        keepImage.checked = false;
      }
      doc.getElementById('keep-image-row').classList.toggle('hidden', !snapshot.withdrawn?.image_path);
      const submitted = snapshot.status === 'submitted';
      const texts = snapshot.response?.corrections ?? [];
      actions.classList.toggle('hidden', !submitted && !texts.length);
      withdraw.classList.toggle('hidden', !submitted || snapshot.answer_delivered);
      doc.getElementById('correct-form').classList.toggle('hidden', !submitted || !snapshot.answer_delivered);
      const list = doc.getElementById('corrections');
      list.textContent = '';
      texts.forEach((text, index) => {
        const item = doc.createElement('p');
        item.className = 'history-note-text';
        item.textContent = '訂正 ' + (index + 1) + '　' + text;
        list.appendChild(item);
      });
    }
    let currentStatus = null;
    let currentScreen = null;
    let renderedInputTurnId = null;
    let renderedSessionId = null;
    let isClosing = false;
    let eventSource = null;

    // --- DOM Elements Cache ---
    const screenTitleEl = doc.getElementById('screen-title');
    const exportBtn = doc.getElementById('export-btn');
    const pageDrawBtn = doc.getElementById('page-draw-btn');
    const closeSessionBtn = doc.getElementById('close-session-btn');
    const closeSessionDialog = doc.getElementById('close-session-dialog');
    const progressEl = doc.getElementById('ai-progress');
    const statusBadgeEl = doc.getElementById('status-badge');
    const connectionStatusEl = doc.getElementById('connection-status');
    const idleBannerEl = doc.getElementById('idle-banner');
    const closedBannerEl = doc.getElementById('closed-banner');
    const historyLink = doc.getElementById('history-link');
    const historyHint = doc.getElementById('history-hint');
    const bodySectionEl = doc.getElementById('body-section');
    const bodyInteractionHint = doc.getElementById('body-interaction-hint');
    const bodyContentEl = doc.getElementById('body-content');
    const responseFormEl = doc.getElementById('response-form');
    const questionsContainerEl = doc.getElementById('questions-container');
    const imagePreview = doc.getElementById('image-preview');
    const imageRemove = doc.getElementById('image-remove');
    const imageEditor = createImageEditor(doc, win, imagePreview, imageRemove, showError);
    const imageHint = doc.getElementById('image-hint');
    let imageFile = null;
    let canAttach = false;

    function setImage(file) {
      if (imageFile) URL.revokeObjectURL(imagePreview.src);
      imageFile = file;
      if (file) imagePreview.src = URL.createObjectURL(file);
      else imagePreview.removeAttribute('src');
      imageEditor.reset(file);
    }

    function attachImage(event) {
      const files = (event.clipboardData || event.dataTransfer).files;
      if (!files.length) return;
      event.preventDefault();
      if (noteInputEl.disabled || !canAttach) return;
      if (files.length !== 1 || files[0].type !== 'image/png' || files[0].size > 6 * 1024 * 1024) {
        showError('6 MiB 以下の PNG 画像を1枚選んでください。');
        return;
      }
      hideError();
      setImage(files[0]);
    }

    const noteCard = doc.getElementById('note-card');
    const submitActions = doc.getElementById('submit-actions');
    const noteInputEl = doc.getElementById('note-input');
    const errorMessageEl = doc.getElementById('error-message');
    const errorTextEl = doc.getElementById('error-text');
    const dismissErrorBtn = doc.getElementById('dismiss-error-btn');
    const submitBtn = doc.getElementById('submit-btn');
    const submitBtnText = doc.getElementById('submit-btn-text');
    const submitSpinner = doc.getElementById('submit-spinner');
    const turnDialog = doc.getElementById('turn-dialog');
    const turnHistory = turnDialog && history.createTurnNavigator(env);
    const submitShortcutModEl = doc.getElementById('submit-shortcut-mod');

    function updateConnectionStatus(type, label) {
      if (!connectionStatusEl) return;
      connectionStatusEl.className = `connection-status status-${type}`;
      const textEl = connectionStatusEl.querySelector('.status-text');
      if (textEl) {
        textEl.textContent = label;
      }
    }

    function stopSSE() {
      if (eventSource && typeof eventSource.close === 'function') {
        eventSource.close();
      }
      updateConnectionStatus('closed', '切断済み');
    }

    function updateStatusBadge(status, delivered = false) {
      if (!statusBadgeEl) return;
      const badgeTextEl = statusBadgeEl.querySelector('.badge-text');

      if (status === 'awaiting_input') {
        statusBadgeEl.className = 'status-badge badge-awaiting';
        if (badgeTextEl) badgeTextEl.textContent = isCurrentAnswer(submission) ? '送信中' : '入力待ち';
      } else if (status === 'submitted') {
        statusBadgeEl.className = 'status-badge badge-submitted';
        if (badgeTextEl) badgeTextEl.textContent = delivered ? 'wait に引き渡し済み' : 'サーバー受理済み';
      } else if (status === 'closed') {
        statusBadgeEl.className = 'status-badge badge-closed';
        if (badgeTextEl) badgeTextEl.textContent = '終了済み';
      } else {
        statusBadgeEl.className = 'status-badge badge-loading';
        if (badgeTextEl) badgeTextEl.textContent = '待機中';
      }
    }

    function updatePageDrawButtonState() {
      if (!pageDrawBtn) return;
      const hasBody = Boolean(
        bodySectionEl &&
        bodySectionEl.classList &&
        !bodySectionEl.classList.contains('hidden')
      );
      const visible = currentStatus === 'awaiting_input' && Boolean(currentScreen) && hasBody;
      pageDrawBtn.disabled = !visible || isCurrentAnswer(submission);
      pageDrawBtn.classList.toggle('hidden', !visible);
      bodyInteractionHint?.classList.toggle('hidden', !visible);
    }

    function updateCloseButtonState() {
      if (!closeSessionBtn) return;
      const active = currentStatus === 'awaiting_input' || currentStatus === 'submitted';
      closeSessionBtn.disabled = isClosing || !active;
      closeSessionBtn.textContent = isClosing ? '終了中...' : '終了';
      closeSessionBtn.classList.toggle('hidden', currentStatus === 'closed');
    }

    function hideAllBanners() {
      if (idleBannerEl) idleBannerEl.classList.add('hidden');
      if (closedBannerEl) closedBannerEl.classList.add('hidden');
    }

    function updateTitle(title) {
      const defaultTitle = 'rikaito';
      const displayTitle =
        title && typeof title === 'string' && title.trim().length > 0
          ? title.trim()
          : defaultTitle;

      if (screenTitleEl) {
        screenTitleEl.textContent = displayTitle;
      }
      doc.title = displayTitle === defaultTitle ? defaultTitle : `${displayTitle} - rikaito`;
    }

    function showError(message) {
      if (!errorMessageEl || !errorTextEl) return;
      errorTextEl.textContent = message;
      errorMessageEl.classList.remove('hidden');
      if (typeof errorMessageEl.scrollIntoView === 'function') {
        errorMessageEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }

    function hideError() {
      if (!errorMessageEl) return;
      errorMessageEl.classList.add('hidden');
      if (errorTextEl) errorTextEl.textContent = '';
    }

    function updateFormControls() {
      const editable = isEditableStatus(currentStatus) && !!currentScreen;
      const sending = isCurrentAnswer(submission);
      const shouldDisable = !editable || sending;
      submitActions?.classList.toggle('hidden', !editable);
      if (submitBtn) submitBtn.disabled = shouldDisable;
      if (submitBtnText) submitBtnText.textContent = sending ? '送信中...' : '回答を送信';
      submitSpinner?.classList.toggle('hidden', !sending);

      if (questionsContainerEl) {
        const inputs = questionsContainerEl.querySelectorAll('.question-input');
        inputs.forEach((input) => {
          input.disabled = shouldDisable;
        });

        const optionButtons = questionsContainerEl.querySelectorAll('.option-btn');
        optionButtons.forEach((btn) => {
          btn.disabled = shouldDisable;
        });

        const helperButtons = questionsContainerEl.querySelectorAll('.helper-btn');
        helperButtons.forEach((btn) => {
          btn.disabled = shouldDisable;
        });
      }

      if (noteInputEl) {
        noteInputEl.disabled = shouldDisable;
        imageEditor.disable(shouldDisable);
      }

      updatePageDrawButtonState();
    }

    function renderQuestions(questions) {
      fields = [];
      if (!questionsContainerEl) return;
      questionsContainerEl.textContent = '';
      if (!Array.isArray(questions)) return;

      let matrix;
      questions.forEach((q, index) => {
        if (!q || typeof q.id !== 'string' || !q.id) return;
        if (q.matrix && q.matrix !== questions[index - 1]?.matrix) {
          matrix = doc.createElement('div');
          matrix.className = 'card question-matrix';
          questionsContainerEl.appendChild(matrix);
        }
        const field = createQuestionCard(doc, q, index, saveForm, showError);
        (q.matrix ? matrix : questionsContainerEl).appendChild(field.card);
        fields.push(field);
      });
    }

    function getSanitizeBodyHtml() {
      if (win && win.rikaitoSanitize && typeof win.rikaitoSanitize.sanitizeBodyHtml === 'function') {
        return win.rikaitoSanitize.sanitizeBodyHtml;
      }
      if (typeof require === 'function') {
        return require('./sanitize.js').sanitizeBodyHtml;
      }
      return null;
    }

    let renderedSections = [];

    function patchSections(screen) {
      if (!screen.sections?.length || renderedSections.length !== screen.sections.length) return false;
      for (const [index, section] of screen.sections.entries()) {
        const entry = renderedSections[index];
        if (entry.html === section.html) continue;

        const target = entry.node;
        const below = renderedSections[index + 1]?.node ?? responseFormEl;
        const anchor = target.getBoundingClientRect().bottom <= 0 ? below : null;
        const top = anchor?.getBoundingClientRect().top;
        const fragment = getSanitizeBodyHtml()(section.html, doc);
        target.textContent = '';
        target.appendChild(fragment);
        entry.html = section.html;
        if (anchor) win.scrollBy(0, anchor.getBoundingClientRect().top - top);
      }
      updateExportButton(screen);
      return true;
    }

    function renderBody(screen) {
      if (!bodySectionEl || !bodyContentEl) return;

      const bodyHtml = screen?.sections ?? screen?.body_html;
      renderedSections = [];
      bodyContentEl.textContent = '';
      const sanitizeFn = getSanitizeBodyHtml();
      if (sanitizeFn && bodyHtml) {
        const sanitized = sanitizeFn(bodyHtml, doc);
        if (sanitized.childNodes.length > 0) {
          if (screen.sections) {
            renderedSections = screen.sections.map(({ html }, i) => ({ html, node: sanitized.childNodes[i] }));
          }
          bodyContentEl.appendChild(sanitized);
          bodySectionEl.classList.remove('hidden');
          updateExportButton(screen);
          return;
        }
      }
      bodySectionEl.classList.add('hidden');
      updateExportButton(null);
    }

    function clearScreenContent() {
      renderedInputTurnId = null;
      updateTitle(null);
      if (responseFormEl) {
        responseFormEl.classList.add('hidden');
      }
      renderBody(null);
      renderQuestions([]);
      if (noteInputEl) {
        noteInputEl.value = '';
      }
      hideError();
    }

    function renderReadOnly({ screen, turn_id, updated_from, answer_delivered }, hideNote) {
      const closed = currentStatus === 'closed';
      updateStatusBadge(currentStatus, answer_delivered);
      hideAllBanners();
      if (screen) {
        renderScreenIfNeeded(screen, turn_id, updated_from);
      } else if (!closed || renderedInputTurnId === null) {
        clearScreenContent();
      }
      if (closed) {
        closedBannerEl?.classList.remove('hidden');
        stopSSE();
      } else if (!screen && currentStatus === 'idle') {
        idleBannerEl?.classList.remove('hidden');
      }
      noteCard?.classList.toggle('hidden', hideNote);
      updateFormControls();
      updateCloseButtonState();
    }

    function updateExportButton(screen) {
      if (!exportBtn) return;
      exportBtn.classList.toggle('hidden', !screen);
      if (!screen) {
        exportBtn.onclick = null;
        return;
      }
      // Keep the displayed screen available even if the final SSE state omits it.
      exportBtn.onclick = async () => {
        exportBtn.disabled = true;
        try {
          await win.rikaitoExport.download(screen, theme.current);
        } catch (error) {
          console.error(error);
          win.alert('HTMLファイルを作成できませんでした。');
        } finally {
          exportBtn.disabled = false;
        }
      };
    }

    function renderScreenIfNeeded(screen, turnId, updatedFrom) {
      const title = screen && typeof screen.title === 'string' ? screen.title : null;
      updateTitle(title);
      if (responseFormEl) {
        responseFormEl.classList.remove('hidden');
      }

      const isNewRender =
        renderedInputTurnId !== turnId || renderedSessionId !== currentAnswer.session_id;
      if (isNewRender) {
        const patched = updatedFrom === renderedInputTurnId &&
          renderedSessionId === currentAnswer.session_id && patchSections(screen);
        renderedInputTurnId = turnId;
        renderedSessionId = currentAnswer.session_id;
        if (!patched) renderBody(screen);
        renderQuestions(screen.questions);
        if (noteInputEl) {
          noteInputEl.value = '';
        }
        hideError();
        if (!patched && typeof win.scrollTo === 'function') {
          win.scrollTo({ top: 0, behavior: 'smooth' });
        }
      }
      return isNewRender;
    }

    function fillForm(answers, note) {
      hideError();
      for (const field of fields) field.restore(answers.get(field.id));
      if (noteInputEl) noteInputEl.value = note;
    }

    function transitionAnswer(next, snapshot, status) {
      const changed = !isCurrentAnswer(next);
      if (closeSessionDialog?.open && (changed || status === 'closed')) closeSessionDialog.close();
      updateAnswerActions(snapshot, changed);
      const editing = status === 'awaiting_input' && snapshot.screen;
      if (draft && !editing) {
        keepLocalDraft(draft, imageFile, submission);
      } else if (draft && changed && (submission || next.turn_id === currentAnswer.turn_id)) {
        // With a POST in flight, wait for a conflict before restoring a skipped section update.
        const carryTo = snapshot.updated_from === currentAnswer.turn_id ? next : null;
        keepLocalDraft(draft, imageFile, submission, carryTo);
        discardDraft();
      }
      if (changed) submission = null;
      currentAnswer = next;
      if (!editing) discardDraft();
      else if (changed || !draft) startDraft(snapshot.updated_from);
      if (imageFile && (changed || !editing)) setImage(null);
    }

    function updateUI(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return;

      const newSessionId =
        typeof snapshot.session_id === 'string' && snapshot.session_id.length > 0
          ? snapshot.session_id
          : null;
      const newTurnId = typeof snapshot.turn_id === 'number' ? snapshot.turn_id : null;
      const newStatus = normalizeStatus(snapshot.status);
      const screen = snapshot.screen ?? null;

      const isNewSession =
        newSessionId !== null && currentAnswer.session_id !== null && newSessionId !== currentAnswer.session_id;
      if (isNewSession) {
        if (previousDrafts) {
          previousDrafts.textContent = '';
          previousDrafts.classList.add('hidden');
        }
        discardDraft();
        if (correction) correction.value = '';
        renderedInputTurnId = null;
        renderedSessionId = null;
        isClosing = false;
      }

      const revision = snapshot.answer_revision ?? 0;
      const sameTurn = !isNewSession && currentAnswer.turn_id === newTurnId;
      const revised = sameTurn && revision > currentAnswer.answer_revision;
      if ((sameTurn && revision < currentAnswer.answer_revision) ||
          (!isNewSession && !revised && isStaleSnapshot(currentAnswer.turn_id, currentStatus, newTurnId, newStatus))) {
        return false;
      }
      const next = {
        session_id: newSessionId ?? currentAnswer.session_id,
        turn_id: newTurnId,
        answer_revision: revision,
      };
      transitionAnswer(next, snapshot, newStatus);
      canAttach = Boolean(snapshot.record_id);
      if (imageHint) imageHint.textContent = newStatus === 'awaiting_input'
        ? (canAttach ? 'PNG 1枚（6 MiBまで）を貼り付け・ドロップで追加または差し替え' : '保存無効のため画像は添付できません')
        : (snapshot.response?.image_path ? 'PNG 画像1枚を添付済み' : '');
      currentStatus = newStatus;
      currentScreen = screen;
      turnHistory?.update(snapshot);
      historyLink?.classList.toggle('hidden', newStatus === 'closed');
      historyHint?.classList.toggle('hidden', !historyLink || newStatus !== 'closed');
      if (progressEl) {
        const progress = newStatus === 'submitted' && snapshot.progress;
        progressEl.textContent = progress ? `AI の進捗　${progress}` : '';
        progressEl.classList.toggle('hidden', !progress);
      }

      if (!isEditableStatus(newStatus) || !screen) {
        const reply = snapshot.response;
        renderReadOnly(snapshot, !!reply && !reply.note && !reply.image_path);
        if (newStatus === 'idle' || !screen) return;
      } else {
        noteCard?.classList.remove('hidden');
        hideAllBanners();
        updateStatusBadge('awaiting_input');
        // Only re-render form on a new turn so SSE reconnects preserve draft input.
        if (renderScreenIfNeeded(screen, newTurnId, snapshot.updated_from) || revised) {
          if (keepImage && snapshot.withdrawn?.image_path) keepImage.checked = draft.keep_image ?? true;
          if (!draft.answers && snapshot.withdrawn) {
            const { answers, note } = snapshot.withdrawn;
            saveDraft({ answers: answers.map(({ id, answer }) => [id, answer]), note });
          }
          if (draft.answers) fillForm(new Map(draft.answers), draft.note);
        }
        updateFormControls();
        updateCloseButtonState();
        return;
      }

      if (snapshot.response) {
        const { answers, note } = snapshot.response;
        // The server appends answers for unknown IDs after the screen's questions.
        const questions = screen?.questions ?? [];
        if (answers.length > questions.length) {
          const extra = answers.slice(questions.length).map(({ id }) => ({ id, text: id }));
          renderQuestions([...questions, ...extra]);
          updateFormControls();
        }
        fillForm(new Map(answers.map(({ id, answer }) => [id, answer])), note);
      }
    }

    function applySnapshot(snapshot) {
      if (updateUI(snapshot) === false) return;
      if (isCurrentAnswer(snapshot) && snapshot.status === currentStatus) {
        win.rikaitoComments?.update(snapshot, draft, saveDraft);
        win.rikaitoDraw?.update(snapshot, draft, saveDraft);
        win.rikaitoComments?.reconcileSends?.();
      }
    }

    async function submitResponse() {
      if (turnDialog?.open || closeSessionDialog?.open || isCurrentAnswer(submission)) return;
      if (!isEditableStatus(currentStatus) || currentAnswer.turn_id === null) {
        return;
      }

      if (draft?.comments?.some(([, text]) => text.trim()) &&
          !win.confirm('未送信のコメントがあります。回答を送信するとコメントの下書きは消えます。送信しますか？')) {
        return;
      }

      for (const field of fields) {
        if (field.validate && !field.validate()) return;
      }
      const entries = readAnswers(true);
      const answers = Object.fromEntries(entries);
      const note = noteInputEl ? noteInputEl.value.trim() : '';
      const collectedDrawings =
        win.rikaitoDraw && typeof win.rikaitoDraw.collect === 'function'
          ? win.rikaitoDraw.collect()
          : [];
      const drawings = Array.isArray(collectedDrawings) ? collectedDrawings : [];
      const pageDrawing =
        collectedDrawings && collectedDrawings.page_drawing
          ? collectedDrawings.page_drawing
          : null;

      const pending = { ...currentAnswer };
      const stillAwaiting = () => submission === pending && currentStatus === 'awaiting_input';
      submission = pending;
      let accepted = false;
      updateStatusBadge(currentStatus);
      hideError();
      updateFormControls();

      try {
        const bodyPayload = {
          turn_id: pending.turn_id,
          answers,
          note,
        };
        if (pending.answer_revision) bodyPayload.answer_revision = pending.answer_revision;
        if (keepImage?.checked && pending.answer_revision) bodyPayload.keep_image = true;
        if (imageFile) {
          let png;
          try {
            png = await imageEditor.png(imageFile);
          } catch (error) {
            if (stillAwaiting()) showError(error.message);
            return;
          }
          const bytes = new Uint8Array(await png.arrayBuffer());
          if (!stillAwaiting()) return;
          let binary = '';
          for (let i = 0; i < bytes.length; i += 32768) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
          }
          bodyPayload.image_png = btoa(binary);
        }
        if (drawings.length > 0) {
          bodyPayload.drawings = drawings;
        } else if (pageDrawing) {
          bodyPayload.page_drawing = pageDrawing;
        }
        if (pending.session_id !== null) {
          bodyPayload.session_id = pending.session_id;
        }
        const res = await fetchFn('/api/respond', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Rikaito-Request': '1',
          },
          body: JSON.stringify(bodyPayload),
        });

        accepted = res.ok;
        // Ignore stale HTTP completion if SSE has already advanced, switched session, or closed
        if (!stillAwaiting()) return;

        if (res.ok) {
          if (imageFile) setImage(null);
          if (imageHint) imageHint.textContent = bodyPayload.image_png || bodyPayload.keep_image ? 'PNG 画像1枚を添付済み' : '';
          currentStatus = 'submitted';
          discardDraft();
          win.rikaitoComments?.setStatus(currentStatus);
          win.rikaitoDraw?.setStatus(currentStatus, bodyPayload);
          renderReadOnly({ screen: currentScreen, turn_id: pending.turn_id },
            !note && !bodyPayload.image_png && !bodyPayload.keep_image);
          fillForm(new Map(entries), note);
        } else if (res.status === 409) {
          let message = '画面の状態が更新されました。最新の表示に同期しています…';
          try {
            const errData = await res.json();
            if (errData && errData.error) {
              message = `送信が競合しました: ${errData.error}`;
            }
          } catch (_) {}
          if (stillAwaiting()) showError(message);
        } else {
          let message = `送信に失敗しました (ステータス: ${res.status})`;
          try {
            const errData = await res.json();
            if (errData && errData.error) {
              message = errData.error;
            }
          } catch (_) {}
          if (stillAwaiting()) showError(message);
        }
      } catch (err) {
        if (stillAwaiting()) {
          showError(`通信エラーが発生しました: ${err.message || 'サーバーに接続できません'}`);
        }
      } finally {
        if (!accepted && currentAnswer.session_id === pending.session_id) pending.recover?.();
        if (submission === pending) {
          submission = null;
          if (currentStatus === 'awaiting_input') updateStatusBadge(currentStatus);
          updateFormControls();
        }
      }
    }

    function hasResponseInput() {
      const hasAnswer = readAnswers(false).some(([, answer]) => typeof answer === 'string'
        ? answer.trim()
        : answer.value?.trim() || answer.quick || answer.selected?.length || answer.supplement?.trim());
      return hasAnswer || noteInputEl?.value.trim() || imageFile || keepImage?.checked || win.rikaitoDraw?.hasDraft?.();
    }

    function hasUnsentInput() {
      if (currentStatus === 'submitted') {
        const text = correction?.value;
        return Boolean(text?.trim() &&
          (!isCurrentAnswer(pendingCorrection) || text !== pendingCorrection.correction));
      }
      return hasResponseInput() || draft?.comments?.some(([, text]) => text.trim());
    }

    function requestCloseSession() {
      if (closeSessionBtn.disabled || closeSessionDialog?.open) return;
      if (hasUnsentInput()) closeSessionDialog?.showModal();
      else closeSession();
    }

    async function closeSession() {
      if (isClosing || currentStatus === 'closed') return;
      if (currentStatus !== 'awaiting_input' && currentStatus !== 'submitted') return;

      const closingSessionId = currentAnswer.session_id;
      isClosing = true;
      hideError();
      updateCloseButtonState();

      try {
        const closeUrl =
          closingSessionId !== null
            ? `/api/close?session_id=${encodeURIComponent(closingSessionId)}`
            : '/api/close';
        const res = await fetchFn(closeUrl, {
          method: 'POST',
          headers: { 'X-Rikaito-Request': '1' },
          keepalive: true,
        });
        if (currentAnswer.session_id !== closingSessionId) {
          return;
        }
        if (res.ok) {
          const snapshot = await res.json();
          if (currentAnswer.session_id !== closingSessionId) return;
          isClosing = false;
          applySnapshot(snapshot);
        } else if (currentStatus !== 'closed') {
          showError(`対話の終了に失敗しました (ステータス: ${res.status})`);
        }
      } catch (err) {
        if (currentAnswer.session_id === closingSessionId && currentStatus !== 'closed') {
          showError(`通信エラーが発生しました: ${err.message || 'サーバーに接続できません'}`);
        }
      } finally {
        if (isClosing && currentAnswer.session_id === closingSessionId) {
          isClosing = false;
          updateCloseButtonState();
        }
      }
    }

    function generateClientId() {
      if (win && win.crypto && typeof win.crypto.randomUUID === 'function') {
        return win.crypto.randomUUID();
      }
      return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    const clientId = generateClientId();

    function notifyTabClosing() {
      if (currentStatus === 'closed' || isClosing || currentAnswer.session_id === null) return;
      const turnQuery =
        typeof currentAnswer.turn_id === 'number' && Number.isInteger(currentAnswer.turn_id) && currentAnswer.turn_id >= 0
          ? `&turn_id=${encodeURIComponent(currentAnswer.turn_id)}`
          : '';
      const sessionQuery = `&session_id=${encodeURIComponent(currentAnswer.session_id)}`;
      const url = `/api/tab-closing?client_id=${encodeURIComponent(clientId)}${turnQuery}${sessionQuery}`;
      if (nav && typeof nav.sendBeacon === 'function') {
        if (nav.sendBeacon(url) !== false) {
          return;
        }
      }
      if (typeof fetchFn === 'function') {
        try {
          const promise = fetchFn(url, {
            method: 'POST',
            headers: { 'X-Rikaito-Request': '1' },
            keepalive: true,
          });
          if (promise && typeof promise.catch === 'function') {
            promise.catch(() => {});
          }
        } catch (_) {}
      }
    }

    function initSSE() {
      updateConnectionStatus('connecting', '接続中...');

      try {
        eventSource = new EventSourceCtor(`/api/events?client_id=${encodeURIComponent(clientId)}`);
      } catch (err) {
        console.error('Failed to initialize EventSource:', err);
        updateConnectionStatus('error', '未接続');
        return null;
      }

      eventSource.onopen = () => {
        if (currentStatus === 'closed') return;
        updateConnectionStatus('connected', '接続中');
      };

      eventSource.addEventListener('state', (event) => {
        try {
          applySnapshot(JSON.parse(event.data));
        } catch (err) {
          console.error('Failed to parse SSE state payload:', err);
        }
      });

      eventSource.onerror = () => {
        if (currentStatus === 'closed') return;
        updateConnectionStatus('reconnecting', '再接続中...');
      };

      return eventSource;
    }

    function setupEventListeners() {
      if (responseFormEl) {
        responseFormEl.addEventListener('submit', (e) => {
          e.preventDefault();
          submitResponse();
        });
      }

      if (noteInputEl) {
        noteInputEl.addEventListener('paste', attachImage);
        noteCard?.addEventListener('dragover', (event) => {
          if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        });
        noteCard?.addEventListener('drop', attachImage);
        imageRemove?.addEventListener('click', () => setImage(null));
        noteInputEl.addEventListener('input', saveForm);
        noteInputEl.addEventListener('keydown', handleTextareaKeydown);
      }

      bodyContentEl?.addEventListener('toggle', history.pauseClosedDetailsMedia, true);

      win.addEventListener('keydown', (e) => {
        // A blank response is allowed through the explicit form button only.
        if (isSubmitShortcut(e) && isEditableStatus(currentStatus) && hasResponseInput()) {
          e.preventDefault();
          submitResponse();
        }
      });

      win.addEventListener('resize', () => {
        if (!questionsContainerEl) return;
        questionsContainerEl.querySelectorAll('.question-input').forEach(autoResizeTextarea);
      });

      win.addEventListener('pagehide', () => {
        notifyTabClosing();
      });

      if (dismissErrorBtn) {
        dismissErrorBtn.addEventListener('click', () => {
          hideError();
        });
      }

      if (pageDrawBtn) {
        pageDrawBtn.addEventListener('click', () => {
          if (pageDrawBtn.disabled) return;
          const draw = win && win.rikaitoDraw;
          if (!draw) return;
          if (typeof draw.isPageMode === 'function' && draw.isPageMode()) {
            if (typeof draw.exitPageMode === 'function') {
              draw.exitPageMode();
            }
          } else if (typeof draw.enterPageMode === 'function') {
            draw.enterPageMode();
          }
        });
      }

      closeSessionBtn?.addEventListener('click', requestCloseSession);
      closeSessionDialog?.addEventListener('submit', event => {
        if (event.submitter?.value === 'end') closeSession();
      });
    }

    function init() {
      theme.init();
      if (submitShortcutModEl) {
        submitShortcutModEl.textContent = isMacPlatform(nav) ? '⌘' : 'Ctrl';
      }
      updatePageDrawButtonState();
      updateCloseButtonState();
      setupEventListeners();
      return initSSE();
    }

    return {
      init,
      updateUI,
      submitResponse,
      closeSession,
      toggleTheme: theme.toggle,
      getState: () => ({
        currentSessionId: currentAnswer.session_id,
        currentTurnId: currentAnswer.turn_id,
        currentStatus,
        renderedInputTurnId,
        submittingTurnId: submission?.turn_id ?? null,
        currentTheme: theme.current,
      }),
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      isStaleSnapshot,
      createApp,
    };
  } else if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    const app = createApp({
      document,
      window,
      navigator: window.navigator,
      fetch: window.fetch.bind(window),
      EventSource: window.EventSource,
    });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => app.init());
    } else {
      app.init();
    }
  }
})();
