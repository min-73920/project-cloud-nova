/* ==========================================================================
   ストーカー接近通知 — デモアプリケーション本体 (完全オフライン対応)
   Unslop & Hallmark pass:
   - 単一ストロークSVGアイコン統一（絵文字・記号アイコン・感嘆符の排除）
   - 専用URL（?mode=live&role=victim|offender）でのフルスクリーン専用アプリ化
   - スマホ1台プレゼン時のゼロスクロール3画面スイッチャー
   ========================================================================== */

(function () {
  "use strict";

  const METERS_PER_PX = 1.25;

  const DEFAULT_CONFIG = {
    warnDist: 300,
    alertDist: 100,
    releaseBuf: 20,
    lostSec: 30,
    soundEnabled: true,
  };

  let config = { ...DEFAULT_CONFIG };

  // 統一 1.75px ストローク SVG アイコン
  const ICON_SVG = {
    safe: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    alert: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    lost: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.58 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>`,
  };

  const sim = {
    scenario: "approach",
    playing: false,
    speed: 1,
    progress: 0,
    victim: { x: 400, y: 310 },
    offender: { x: 160, y: 80 },
    trail: [],
    signalLost: false,
    alertState: "safe",
    victimShowMap: false,
    victimCalledCenter: false,
    autoCalledOffenderInScenario: false,
    draggingTarget: null,
    logs: [],
    todayAlertCount: 0,
    rafId: null,
    lastFrameTime: 0,
    battery: 84,
    mobilePane: "center",
  };

  const SCENARIOS = {
    approach: {
      name: "接近する日",
      durationSec: 20,
      victimStart: { x: 400, y: 310 },
      path: [
        { t: 0.0, x: 120, y: 70 },
        { t: 0.25, x: 245, y: 175 },
        { t: 0.45, x: 345, y: 270 },
        { t: 0.58, x: 355, y: 280 },
        { t: 0.78, x: 240, y: 165 },
        { t: 1.0, x: 110, y: 65 },
      ],
      narration: (p, state) => {
        if (p === 0) return "「再生」を押すと、接近検知から監視センターの対応・離脱までを実演します。";
        if (state === "alert") {
          if (sim.autoCalledOffenderInScenario) {
            return "監視センターから加害者へ電話し、離脱を要請しています。加害者端末には接近通知は出ません。";
          }
          return `接近距離（${config.alertDist}m）に入りました。目撃前に被害者スマホへ警告が届き、加害者側には一切通知されません。`;
        }
        if (state === "warn") {
          if (sim.autoCalledOffenderInScenario || p >= 0.58) {
            return `接近距離＋${config.releaseBuf}mより離れたため、被害者スマホは「今は近くにいません」に戻りました。`;
          }
          return `予告距離（${config.warnDist}m）に入りました。被害者へはまだ通知せず、監視センターが先行して注視します。`;
        }
        if (p >= 0.6) {
          return "予告距離の外へ離脱し、平常監視に戻りました。接近から離脱までの経緯はすべて記録されます。";
        }
        return "対象者が北側から移動しています。予告距離の外のため、被害者スマホは平常表示のままです。";
      },
    },
    safe_day: {
      name: "近づかない日（0回）",
      durationSec: 14,
      victimStart: { x: 400, y: 310 },
      path: [
        { t: 0.0, x: 100, y: 75 },
        { t: 0.35, x: 350, y: 55 },
        { t: 0.7, x: 650, y: 80 },
        { t: 1.0, x: 720, y: 190 },
      ],
      narration: (p) => {
        if (p === 0) return "1日を通して近づかなかった日です。通知が来ない日は安心して外出でき、記録にも「0回」が残ります。";
        if (p < 0.95) return "対象者は北側の別エリアを移動中です。被害者スマホは「今は近くにいません」のまま推移します。";
        return "本日の接近回数は「0回」として記録されました。「記録・証明」タブから客観的な遵守履歴を確認できます。";
      },
    },
    signal_lost: {
      name: "通信途絶（端末の外れ・電池切れ）",
      durationSec: 14,
      victimStart: { x: 400, y: 310 },
      path: [
        { t: 0.0, x: 160, y: 110 },
        { t: 0.25, x: 190, y: 120 },
        { t: 0.8, x: 190, y: 120 },
        { t: 1.0, x: 170, y: 105 },
      ],
      narration: (p) => {
        if (p === 0) return "端末の外れ・電池切れを再現します。異常時も知らせるため、通知が来ない平常時を信頼できます。";
        if (p < 0.25) return "平常監視中です。まもなく対象者端末からの位置送信が途絶えます。";
        if (p < 0.82) return "位置送信が一定時間途絶えたため、被害者に「位置が確認できません」、センターに異常警報を表示しています。";
        return "通信復帰が確認され、平常監視に戻りました。途絶時刻もすべて記録されます。";
      },
    },
  };

  const recordsData = buildInitialRecords();
  let selectedRecordIndex = 0;

  const live = {
    active: false,
    role: "victim",
    room: "DEMO-01",
    watchId: null,
    pollTimer: null,
    pollInFlight: false,
    sendInFlight: false,
    lastSentPayload: null,
    serverAvailable: false,
    channel: null,
    localRoomState: {
      victim: null,
      offender: null,
      logs: [],
      alertState: "safe",
    },
    lastAlertState: "safe",
  };

  let audioCtx = null;

  function playTone(type) {
    if (!config.soundEnabled) return;
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === "danger") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.setValueAtTime(660, now + 0.14);
        osc.frequency.setValueAtTime(880, now + 0.28);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
        osc.start(now);
        osc.stop(now + 0.5);
      } else if (type === "warn") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(587, now);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
        osc.start(now);
        osc.stop(now + 0.26);
      } else if (type === "lost") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(392, now);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.start(now);
        osc.stop(now + 0.32);
      }
    } catch (_) {}
  }

  function nowTimeStr() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function calcSimDistanceMeters(a, b) {
    return Math.round(Math.hypot(a.x - b.x, a.y - b.y) * METERS_PER_PX);
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  function evaluateAlertState(distanceMeters, prevState, isSignalLost) {
    if (isSignalLost) return "lost";
    if (distanceMeters <= config.alertDist) return "alert";
    if (prevState === "alert" && distanceMeters <= config.alertDist + config.releaseBuf) {
      return "alert";
    }
    if (distanceMeters <= config.warnDist) return "warn";
    return "safe";
  }

  function interpolatePath(path, progress) {
    if (progress <= path[0].t) return { x: path[0].x, y: path[0].y };
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      if (progress >= a.t && progress <= b.t) {
        const ratio = (progress - a.t) / Math.max(0.0001, b.t - a.t);
        return {
          x: a.x + (b.x - a.x) * ratio,
          y: a.y + (b.y - a.y) * ratio,
        };
      }
    }
    const last = path[path.length - 1];
    return { x: last.x, y: last.y };
  }

  // =========================================================================
  // 監視センター風マップ描画（完全オフライン SVG）
  // =========================================================================
  function buildFictionalMapBaseMarkup(width, height) {
    return `
      <rect x="0" y="0" width="${width}" height="${height}" fill="#ebeef1" />
      <g fill="#e1e6ea">
        <rect x="24" y="20" width="76" height="54" rx="3" />
        <rect x="114" y="20" width="74" height="44" rx="3" />
        <rect x="224" y="20" width="90" height="44" rx="3" />
        <rect x="330" y="20" width="60" height="44" rx="3" />
        <rect x="416" y="20" width="78" height="44" rx="3" />
        <rect x="24" y="106" width="76" height="62" rx="3" />
        <rect x="114" y="106" width="74" height="62" rx="3" />
        <rect x="224" y="106" width="84" height="62" rx="3" />
        <rect x="322" y="106" width="68" height="62" rx="3" />
        <rect x="416" y="106" width="76" height="62" rx="3" />
        <rect x="24" y="194" width="76" height="96" rx="3" />
        <rect x="114" y="194" width="74" height="96" rx="3" />
        <rect x="224" y="194" width="84" height="96" rx="3" />
        <rect x="322" y="194" width="68" height="96" rx="3" />
        <rect x="416" y="194" width="76" height="96" rx="3" />
        <rect x="512" y="194" width="82" height="96" rx="3" />
        <rect x="616" y="194" width="82" height="96" rx="3" />
        <rect x="712" y="194" width="68" height="96" rx="3" />
        <rect x="24" y="318" width="76" height="72" rx="3" />
        <rect x="114" y="318" width="74" height="72" rx="3" />
        <rect x="224" y="318" width="84" height="72" rx="3" />
        <rect x="322" y="318" width="68" height="72" rx="3" />
        <rect x="416" y="318" width="76" height="72" rx="3" />
        <rect x="512" y="318" width="82" height="72" rx="3" />
        <rect x="616" y="318" width="82" height="72" rx="3" />
      </g>

      <rect x="${width * 0.64}" y="${height * 0.05}" width="${width * 0.30}" height="${height * 0.28}" rx="12" fill="#d7eadc" stroke="#bcd9c4" stroke-width="1.2" />
      <path d="M ${width * 0.66} ${height * 0.19} Q ${width * 0.78} ${height * 0.12}, ${width * 0.91} ${height * 0.24}" fill="none" stroke="#eff7f1" stroke-width="3" stroke-dasharray="4 3" />

      <g stroke="#f7f9fa" stroke-width="3">
        <line x1="0" y1="${height * 0.16}" x2="${width * 0.63}" y2="${height * 0.16}" />
        <line x1="0" y1="${height * 0.48}" x2="${width}" y2="${height * 0.48}" />
        <line x1="0" y1="${height * 0.74}" x2="${width}" y2="${height * 0.74}" />
        <line x1="${width * 0.13}" y1="0" x2="${width * 0.13}" y2="${height}" />
        <line x1="${width * 0.39}" y1="0" x2="${width * 0.39}" y2="${height}" />
        <line x1="${width * 0.63}" y1="${height * 0.33}" x2="${width * 0.63}" y2="${height}" />
        <line x1="${width * 0.88}" y1="${height * 0.33}" x2="${width * 0.88}" y2="${height}" />
      </g>

      <path d="M 0 ${height * 0.88} Q ${width * 0.32} ${height * 0.77}, ${width * 0.64} ${height * 0.90} T ${width} ${height * 0.82}"
            fill="none" stroke="#bddbf0" stroke-width="24" stroke-linecap="round" />
      <path d="M 0 ${height * 0.88} Q ${width * 0.32} ${height * 0.77}, ${width * 0.64} ${height * 0.90} T ${width} ${height * 0.82}"
            fill="none" stroke="#d4e8f7" stroke-width="14" stroke-linecap="round" />

      <g stroke="#cbd5e1" stroke-width="12" stroke-linecap="round">
        <line x1="0" y1="${height * 0.36}" x2="${width}" y2="${height * 0.36}" />
        <line x1="0" y1="${height * 0.62}" x2="${width}" y2="${height * 0.62}" />
        <line x1="${width * 0.26}" y1="0" x2="${width * 0.26}" y2="${height}" />
        <line x1="${width * 0.50}" y1="0" x2="${width * 0.50}" y2="${height}" />
        <line x1="${width * 0.76}" y1="${height * 0.33}" x2="${width * 0.76}" y2="${height}" />
      </g>
      <g stroke="#ffffff" stroke-width="9" stroke-linecap="round">
        <line x1="0" y1="${height * 0.36}" x2="${width}" y2="${height * 0.36}" />
        <line x1="0" y1="${height * 0.62}" x2="${width}" y2="${height * 0.62}" />
        <line x1="${width * 0.26}" y1="0" x2="${width * 0.26}" y2="${height}" />
        <line x1="${width * 0.50}" y1="0" x2="${width * 0.50}" y2="${height}" />
        <line x1="${width * 0.76}" y1="${height * 0.33}" x2="${width * 0.76}" y2="${height}" />
      </g>

      <line x1="0" y1="${height * 0.19}" x2="${width * 0.64}" y2="${height * 0.19}" stroke="#64748b" stroke-width="4" />
      <line x1="0" y1="${height * 0.19}" x2="${width * 0.64}" y2="${height * 0.19}" stroke="#ffffff" stroke-width="2" stroke-dasharray="10 10" />

      <rect x="${width * 0.05}" y="${height * 0.17}" width="56" height="16" rx="3" fill="#475569" />
      <text x="${width * 0.05 + 28}" y="${height * 0.17 + 11.5}" text-anchor="middle" font-size="9.5" fill="#ffffff" font-weight="700">桜ヶ丘駅</text>

      <text x="${width * 0.78}" y="${height * 0.24}" text-anchor="middle" font-size="11.5" fill="#3a6b4c" font-weight="700"
            style="paint-order:stroke; stroke:rgba(255,255,255,0.85); stroke-width:3px;">桜ヶ丘公園</text>

      <text x="${width * 0.63}" y="${height * 0.60}" text-anchor="middle" font-size="10.5" fill="#526575" font-weight="700"
            style="paint-order:stroke; stroke:rgba(255,255,255,0.9); stroke-width:3px;">みどり商店街</text>

      <text x="${width * 0.20}" y="${height * 0.87}" text-anchor="middle" font-size="10" fill="#3b76a3" font-weight="700"
            style="paint-order:stroke; stroke:rgba(255,255,255,0.8); stroke-width:2.5px;">さくら川</text>

      <g transform="translate(${width - 108}, ${height - 22})">
        <rect x="-8" y="-14" width="96" height="20" rx="3" fill="rgba(255,255,255,0.9)" />
        <line x1="0" y1="0" x2="80" y2="0" stroke="#1b4965" stroke-width="2" />
        <line x1="0" y1="-3.5" x2="0" y2="3.5" stroke="#1b4965" stroke-width="1.6" />
        <line x1="80" y1="-3.5" x2="80" y2="3.5" stroke="#1b4965" stroke-width="1.6" />
        <text x="40" y="-4" text-anchor="middle" font-size="9.5" fill="#1b4965" font-weight="700">100 m</text>
      </g>
    `;
  }

  function renderCenterMap() {
    const svg = document.getElementById("centerMapSvg");
    const v = sim.victim;
    const o = sim.offender;
    const warnR = config.warnDist / METERS_PER_PX;
    const alertR = config.alertDist / METERS_PER_PX;

    const trailPoints = sim.trail.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
    const dist = calcSimDistanceMeters(v, o);
    const midX = (v.x + o.x) / 2;
    const midY = (v.y + o.y) / 2;

    const lineColor =
      sim.alertState === "alert"
        ? "#b91c1c"
        : sim.alertState === "warn"
        ? "#9a5b00"
        : sim.alertState === "lost"
        ? "#6b7280"
        : "#64748b";

    const offenderAbove = o.y <= v.y;
    const vLabelY = offenderAbove ? v.y + 26 : v.y - 18;
    const oLabelY = offenderAbove ? o.y - 18 : o.y + 26;
    const oLabelText = sim.signalLost ? "加害者(最終)" : "加害者";

    svg.innerHTML = `
      ${buildFictionalMapBaseMarkup(800, 500)}
      <circle cx="${v.x}" cy="${v.y}" r="${warnR}" fill="rgba(217, 119, 6, 0.07)" stroke="#d97706" stroke-width="1.6" stroke-dasharray="7 5" />
      <circle cx="${v.x}" cy="${v.y}" r="${alertR}" fill="rgba(185, 28, 28, 0.10)" stroke="#b91c1c" stroke-width="2" />
      ${
        trailPoints
          ? `<polyline points="${trailPoints}" fill="none" stroke="rgba(185, 28, 28, 0.42)" stroke-width="2.5" stroke-dasharray="5 4" />`
          : ""
      }
      <line x1="${v.x}" y1="${v.y}" x2="${o.x}" y2="${o.y}" stroke="${lineColor}" stroke-width="1.6" stroke-dasharray="4 4" />
      ${
        Math.hypot(v.x - o.x, v.y - o.y) > 55
          ? `<g transform="translate(${midX}, ${midY})">
               <rect x="-30" y="-10" width="60" height="20" rx="4" fill="rgba(255,255,255,0.95)" stroke="${lineColor}" stroke-width="1" />
               <text x="0" y="3.5" text-anchor="middle" font-size="10.5" font-weight="700" fill="${lineColor}">
                 ${sim.signalLost ? "途絶中" : dist + " m"}
               </text>
             </g>`
          : ""
      }
      <g data-drag="victim" style="cursor:grab;">
        <circle cx="${v.x}" cy="${v.y}" r="16" fill="rgba(27, 73, 101, 0.14)" />
        <circle cx="${v.x}" cy="${v.y}" r="9.5" fill="#1b4965" stroke="#ffffff" stroke-width="2.5" />
        <rect x="${v.x - 24}" y="${vLabelY - 11}" width="48" height="17" rx="3" fill="rgba(255,255,255,0.92)" />
        <text x="${v.x}" y="${vLabelY + 1.5}" text-anchor="middle" font-size="11" font-weight="700" fill="#14202b">被害者</text>
      </g>
      <g data-drag="offender" style="cursor:grab;" opacity="${sim.signalLost ? "0.6" : "1"}">
        <circle cx="${o.x}" cy="${o.y}" r="16" fill="${sim.signalLost ? "rgba(107,114,128,0.18)" : "rgba(185,28,28,0.15)"}" />
        <circle cx="${o.x}" cy="${o.y}" r="9.5" fill="${sim.signalLost ? "#6b7280" : "#b91c1c"}" stroke="#ffffff" stroke-width="2.5" />
        <rect x="${o.x - 32}" y="${oLabelY - 11}" width="64" height="17" rx="3" fill="rgba(255,255,255,0.92)" />
        <text x="${o.x}" y="${oLabelY + 1.5}" text-anchor="middle" font-size="11" font-weight="700" fill="${sim.signalLost ? "#4b5563" : "#b91c1c"}">${oLabelText}</text>
      </g>
    `;
  }

  function renderVictimMiniMap(dist) {
    const wrap = document.getElementById("victimMiniMapWrap");
    if (!sim.victimShowMap) {
      wrap.classList.add("hidden");
      return;
    }
    wrap.classList.remove("hidden");
    const svg = document.getElementById("victimMiniMapSvg");
    const caption = document.getElementById("victimMiniMapCaption");

    const scale = 0.24;
    const ox = Math.max(14, Math.min(226, 120 + (sim.offender.x - sim.victim.x) * scale));
    const oy = Math.max(14, Math.min(116, 65 + (sim.offender.y - sim.victim.y) * scale));
    const alertR = (config.alertDist / METERS_PER_PX) * scale;

    svg.innerHTML = `
      <rect x="0" y="0" width="240" height="130" fill="#f3f5f7" />
      <circle cx="120" cy="65" r="${alertR}" fill="rgba(185,28,28,0.10)" stroke="#b91c1c" stroke-width="1.5" />
      <circle cx="120" cy="65" r="5.5" fill="#1b4965" stroke="#fff" stroke-width="2" />
      <circle cx="${ox}" cy="${oy}" r="5.5" fill="${sim.signalLost ? "#6b7280" : "#b91c1c"}" stroke="#fff" stroke-width="2" />
      <text x="120" y="81" text-anchor="middle" font-size="9" fill="#14202b" font-weight="700">現在地</text>
    `;
    caption.textContent = sim.signalLost
      ? "対象者の位置が確認できません"
      : `対象者までの距離：約 ${dist} m`;
  }

  // =========================================================================
  // プレゼンモード全体のUI更新
  // =========================================================================
  function addSimLog(type, message) {
    const entry = {
      time: nowTimeStr(),
      type,
      message,
    };
    sim.logs.unshift(entry);
    if (sim.logs.length > 40) sim.logs.pop();

    const todayRec = recordsData[0];
    if (todayRec) {
      todayRec.events.unshift(entry);
      if (type === "danger") {
        sim.todayAlertCount += 1;
        todayRec.alertCount = sim.todayAlertCount;
      }
      renderRecordsSummary();
    }
    renderSimLogs();
  }

  function renderSimLogs() {
    const ul = document.getElementById("centerLogList");
    const labels = {
      safe: "解除",
      warn: "予告",
      danger: "接近",
      lost: "途絶",
      action: "対応",
    };
    ul.innerHTML = sim.logs
      .map(
        (l) => `
        <li class="log-item">
          <span class="log-time">${l.time}</span>
          <span class="log-tag ${l.type}">${labels[l.type] || "記録"}</span>
          <span>${l.message}</span>
        </li>`
      )
      .join("");
  }

  function updatePresentationUI(triggerEvents = true) {
    const dist = calcSimDistanceMeters(sim.victim, sim.offender);
    const prevState = sim.alertState;
    const nextState = evaluateAlertState(dist, prevState, sim.signalLost);
    sim.alertState = nextState;

    if (triggerEvents && nextState !== prevState) {
      if (nextState === "warn") {
        if (prevState === "alert") {
          sim.victimCalledCenter = false;
          addSimLog(
            "safe",
            `接近距離＋${config.releaseBuf}mより離れたため接近警報を解除（現在 ${dist}m）。被害者画面は平常表示に復帰しました。`
          );
        } else {
          playTone("warn");
          addSimLog("warn", `予告距離（${config.warnDist}m）に進入（現在 ${dist}m）。監視センターで先行監視を開始。`);
        }
      } else if (nextState === "alert") {
        playTone("danger");
        addSimLog("danger", `接近距離（${config.alertDist}m）に進入（現在 ${dist}m）。被害者スマホへ接近警告を送信しました。`);
      } else if (nextState === "lost") {
        playTone("lost");
        addSimLog("lost", `加害者端末の位置情報が ${config.lostSec} 秒途絶（端末の外れ・電池切れの疑い）。被害者へ確認不可を通知しました。`);
      } else if (nextState === "safe") {
        sim.victimCalledCenter = false;
        addSimLog("safe", `予告距離（${config.warnDist}m）の外へ離脱（現在 ${dist}m）。平常監視に戻りました。`);
      }
    }

    // 1) 被害者スマホ
    const vFrame = document.getElementById("victimPhoneFrame");
    const vIcon = document.getElementById("victimStatusIcon");
    const vMain = document.getElementById("victimMainMsg");
    const vSub = document.getElementById("victimSubMsg");
    const vBtn = document.getElementById("btnVictimCallCenter");

    vFrame.classList.remove("state-safe", "state-alert", "state-lost");
    if (nextState === "alert") {
      vFrame.classList.add("state-alert");
      vIcon.innerHTML = ICON_SVG.alert;
      vMain.textContent = "近づいています";
      vSub.textContent = "安全な場所へ移動してください";
      vBtn.style.display = "block";
      vBtn.textContent = sim.victimCalledCenter ? "センターへ接続済み" : "センター直結";
      vBtn.classList.toggle("called", sim.victimCalledCenter);
    } else if (nextState === "lost") {
      vFrame.classList.add("state-lost");
      vIcon.innerHTML = ICON_SVG.lost;
      vMain.textContent = "加害者の位置が確認できません";
      vSub.textContent = "端末の外れ・電池切れの可能性があります";
      vBtn.style.display = "block";
      vBtn.textContent = sim.victimCalledCenter ? "センターへ接続済み" : "センター直結";
      vBtn.classList.toggle("called", sim.victimCalledCenter);
    } else {
      vFrame.classList.add("state-safe");
      vIcon.innerHTML = ICON_SVG.safe;
      vMain.textContent = "今は近くにいません";
      vSub.textContent = "端末の外れ・停止時も通知";
      vBtn.style.display = "none";
    }
    renderVictimMiniMap(dist);

    // 2) 監視センター
    const distValEl = document.getElementById("centerDistanceVal");
    const barFill = document.getElementById("distanceBarFill");
    const alertBox = document.getElementById("centerAlertBox");
    const alertBadge = document.getElementById("centerAlertBadge");
    const alertDesc = document.getElementById("centerAlertDesc");
    const signalStatus = document.getElementById("centerSignalStatus");

    distValEl.className = "distance-value";
    barFill.className = "distance-bar-fill";
    alertBox.className = "status-banner";

    document.getElementById("centerThresholdsLabel").textContent =
      `予告 ${config.warnDist}m / 接近 ${config.alertDist}m / 解除 +${config.releaseBuf}m`;

    const pct = Math.max(4, Math.min(100, Math.round((1 - dist / 600) * 100)));
    barFill.style.width = `${sim.signalLost ? 100 : pct}%`;

    if (nextState === "lost") {
      distValEl.textContent = "受信途絶";
      distValEl.classList.add("is-lost");
      barFill.classList.add("is-lost");
      alertBox.classList.add("level-lost");
      alertBadge.textContent = "通信途絶（異常警報）";
      signalStatus.textContent = `GPS受信：途絶（${config.lostSec}秒超過）`;
      alertDesc.textContent = "対象者端末の外れ・電池切れの可能性があります。状況確認を実施してください。";
    } else if (nextState === "alert") {
      distValEl.textContent = `${dist} m`;
      distValEl.classList.add("is-danger");
      barFill.classList.add("is-danger");
      alertBox.classList.add("level-danger");
      alertBadge.textContent = "接近警報（禁止距離内）";
      signalStatus.textContent = "GPS受信：正常";
      alertDesc.textContent = "被害者スマホに接近通知を送信済みです。対象者へ離脱を求め、状況を確認して警察へ連絡してください。";
    } else if (nextState === "warn") {
      distValEl.textContent = `${dist} m`;
      distValEl.classList.add("is-warn");
      barFill.classList.add("is-warn");
      alertBox.classList.add("level-warn");
      alertBadge.textContent = "予告警報（監視強化）";
      signalStatus.textContent = "GPS受信：正常";
      alertDesc.textContent = "予告距離に入りました。被害者へ通知する前に、対象者の移動方向を先行監視しています。";
    } else {
      distValEl.textContent = `${dist} m`;
      alertBadge.textContent = "平常監視中";
      signalStatus.textContent = "GPS受信：正常";
      alertDesc.textContent = "加害者は予告距離の外側にいます。被害者スマホには「今は近くにいません」と表示されています。";
    }

    renderCenterMap();

    // 3) 加害者端末（厳守：被害者接近の通知・距離は一切出さない）
    const oBadge = document.getElementById("offenderStatusBadge");
    const oText = document.getElementById("offenderStatusText");
    const oWear = document.getElementById("offenderWearState");
    const oBat = document.getElementById("offenderBatteryText");
    const oSent = document.getElementById("offenderLastSent");

    if (sim.signalLost) {
      oBadge.classList.add("stopped");
      oText.textContent = "送信停止中";
      oWear.textContent = "異常（外れ・電池切れ）";
      oBat.textContent = "0%";
    } else {
      oBadge.classList.remove("stopped");
      oText.textContent = "位置を送っています";
      oWear.textContent = "正常";
      oBat.textContent = `${sim.battery}%`;
      oSent.textContent = nowTimeStr();
    }

    // ナレーション更新
    const sc = SCENARIOS[sim.scenario];
    if (sc) {
      document.getElementById("narrationText").textContent = sc.narration(sim.progress, nextState);
    }

    // スマホ用 3画面スイッチャーのリアルタイム表示更新
    const btnSwitchCenter = document.querySelector('[data-pres-pane="center"]');
    const btnSwitchVictim = document.querySelector('[data-pres-pane="victim"]');
    const swCenter = document.getElementById("switchCenterState");
    const swVictim = document.getElementById("switchVictimState");
    const swOffender = document.getElementById("switchOffenderState");

    if (swCenter && swVictim && swOffender) {
      btnSwitchCenter.classList.remove("is-caution", "is-alert", "is-muted");
      btnSwitchVictim.classList.remove("is-caution", "is-alert", "is-muted");

      if (nextState === "alert") {
        btnSwitchCenter.classList.add("is-alert");
        btnSwitchVictim.classList.add("is-alert");
        swCenter.textContent = `接近 ${dist} m`;
        swVictim.textContent = "近づいています";
      } else if (nextState === "warn") {
        btnSwitchCenter.classList.add("is-caution");
        swCenter.textContent = `予告 ${dist} m`;
        swVictim.textContent = "近くにいません";
      } else if (nextState === "lost") {
        btnSwitchCenter.classList.add("is-muted");
        btnSwitchVictim.classList.add("is-muted");
        swCenter.textContent = "通信途絶";
        swVictim.textContent = "位置確認不可";
      } else {
        swCenter.textContent = `平常 ${dist} m`;
        swVictim.textContent = "近くにいません";
      }
      swOffender.textContent = sim.signalLost ? "送信停止中" : "送信中・通知なし";
    }
  }

  // =========================================================================
  // シナリオ再生エンジン
  // =========================================================================
  function loadScenario(scenarioKey, autoPlay = false) {
    sim.scenario = scenarioKey;
    sim.playing = false;
    sim.progress = 0;
    sim.signalLost = false;
    sim.victimCalledCenter = false;
    sim.autoCalledOffenderInScenario = false;
    document.getElementById("chkSimulateSignalLost").checked = false;

    const sc = SCENARIOS[scenarioKey];
    sim.victim = { ...sc.victimStart };
    sim.offender = { x: sc.path[0].x, y: sc.path[0].y };
    sim.trail = [{ ...sim.offender }];
    sim.alertState = "safe";
    sim.logs = [];

    document.querySelectorAll(".btn-scenario").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.scenario === scenarioKey);
    });

    addSimLog("action", `シナリオ「${sc.name}」を読み込みました。`);
    updatePlayButton();
    updatePresentationUI(false);

    if (autoPlay) startPlayback();
  }

  function updatePlayButton() {
    const btn = document.getElementById("btnPlayPause");
    btn.textContent = sim.playing ? "一時停止" : "再生";
  }

  function startPlayback() {
    if (sim.progress >= 1) {
      loadScenario(sim.scenario, false);
    }
    sim.playing = true;
    sim.lastFrameTime = performance.now();
    updatePlayButton();
    cancelAnimationFrame(sim.rafId);
    sim.rafId = requestAnimationFrame(tickScenario);
  }

  function pausePlayback() {
    sim.playing = false;
    cancelAnimationFrame(sim.rafId);
    updatePlayButton();
  }

  function tickScenario(now) {
    if (!sim.playing) return;
    const dt = (now - sim.lastFrameTime) / 1000;
    sim.lastFrameTime = now;

    const sc = SCENARIOS[sim.scenario];
    sim.progress = Math.min(1, sim.progress + (dt * sim.speed) / sc.durationSec);

    const pos = interpolatePath(sc.path, sim.progress);
    sim.offender = pos;

    const lastTrail = sim.trail[sim.trail.length - 1];
    if (!lastTrail || Math.hypot(lastTrail.x - pos.x, lastTrail.y - pos.y) > 8) {
      sim.trail.push({ x: pos.x, y: pos.y });
    }

    if (sim.scenario === "approach" && sim.progress >= 0.5 && !sim.autoCalledOffenderInScenario) {
      sim.autoCalledOffenderInScenario = true;
      addSimLog("action", "監視センターから対象者へ電話し、直ちに離れるよう要請しました（記録保存）。");
      showToast("監視センターから離脱要請の電話対応を記録しました");
    }

    if (sim.scenario === "signal_lost") {
      const shouldLost = sim.progress >= 0.25 && sim.progress < 0.82;
      if (sim.signalLost !== shouldLost) {
        sim.signalLost = shouldLost;
        document.getElementById("chkSimulateSignalLost").checked = shouldLost;
      }
    }

    updatePresentationUI(true);

    if (sim.progress >= 1) {
      sim.playing = false;
      updatePlayButton();
      if (sim.scenario === "safe_day") {
        addSimLog("safe", "本日の監視完了：接近回数 0 回（命令遵守として二重保管記録へ保存）。");
        showToast("近づかない日の記録（接近 0 回）を保存しました");
      }
      return;
    }

    sim.rafId = requestAnimationFrame(tickScenario);
  }

  function initMapDragging() {
    const svg = document.getElementById("centerMapSvg");

    function svgPointFromEvent(e) {
      const rect = svg.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 800;
      const y = ((e.clientY - rect.top) / rect.height) * 500;
      return {
        x: Math.max(24, Math.min(776, x)),
        y: Math.max(24, Math.min(476, y)),
      };
    }

    svg.addEventListener("pointerdown", (e) => {
      const group = e.target.closest("[data-drag]");
      if (!group) return;
      sim.draggingTarget = group.dataset.drag;
      pausePlayback();
      svg.setPointerCapture(e.pointerId);
    });

    svg.addEventListener("pointermove", (e) => {
      if (!sim.draggingTarget) return;
      const pt = svgPointFromEvent(e);
      if (sim.draggingTarget === "victim") {
        sim.victim = pt;
      } else {
        sim.offender = pt;
        sim.trail.push({ ...pt });
        if (sim.trail.length > 80) sim.trail.shift();
      }
      updatePresentationUI(true);
    });

    const endDrag = () => {
      sim.draggingTarget = null;
    };
    svg.addEventListener("pointerup", endDrag);
    svg.addEventListener("pointercancel", endDrag);
  }

  // =========================================================================
  // 記録・証明ビュー
  // =========================================================================
  function buildInitialRecords() {
    const list = [];
    const baseDate = new Date();
    for (let i = 0; i < 14; i++) {
      const d = new Date(baseDate);
      d.setDate(baseDate.getDate() - i);
      const label = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;

      const isIncidentDay = i === 3;
      const alertCount = isIncidentDay ? 1 : 0;
      const trail = isIncidentDay
        ? [
            { x: 110, y: 70 },
            { x: 250, y: 170 },
            { x: 350, y: 265 },
            { x: 240, y: 160 },
            { x: 115, y: 75 },
          ]
        : [
            { x: 95 + (i % 4) * 20, y: 65 + (i % 3) * 12 },
            { x: 320, y: 55 + (i % 2) * 18 },
            { x: 610, y: 80 + (i % 3) * 15 },
            { x: 700, y: 160 },
          ];

      const events = isIncidentDay
        ? [
            { time: "18:17:40", type: "safe", message: "安全圏へ離脱を確認。被害者画面は平常表示に復帰しました。" },
            { time: "18:15:10", type: "action", message: "監視センターから対象者へ電話し離脱を要請。離脱開始を確認。" },
            { time: "18:14:22", type: "danger", message: "接近距離（100m）に進入（最小距離 78m）。被害者スマホへ警告を送信。" },
            { time: "18:12:05", type: "warn", message: "予告距離（300m）に進入。監視センターで先行監視を開始。" },
          ]
        : [
            { time: "23:59:00", type: "safe", message: "終日、接近回数 0 回（禁止命令を遵守）。記録を別環境へ二重保管。" },
            { time: "08:00:00", type: "action", message: "端末稼働・GPS受信正常を確認。" },
          ];

      list.push({
        date: i === 0 ? `${label}（本日）` : label,
        alertCount,
        minDist: isIncidentDay ? 78 : 340 + ((i * 17) % 180),
        trail,
        events,
      });
    }
    return list;
  }

  function renderRecordsSummary() {
    const safeDays = recordsData.filter((r) => r.alertCount === 0).length;
    const totalAlerts = recordsData.reduce((acc, r) => acc + r.alertCount, 0);
    document.getElementById("statSafeDays").textContent = `${safeDays} / ${recordsData.length} 日`;
    document.getElementById("statTotalAlerts").textContent = `${totalAlerts} 回`;

    const ul = document.getElementById("recordDayList");
    ul.innerHTML = recordsData
      .map(
        (r, idx) => `
        <li class="day-item ${idx === selectedRecordIndex ? "selected" : ""}" data-rec-idx="${idx}">
          <div>
            <strong class="num" style="font-size:0.86rem; color:var(--ink);">${r.date}</strong>
            <div class="num" style="font-size:0.75rem; color:var(--ink-3);">最小距離：約 ${r.minDist} m</div>
          </div>
          <span class="day-count ${r.alertCount === 0 ? "zero" : "nonzero"}">
            ${r.alertCount === 0 ? "0 回" : `${r.alertCount} 回`}
          </span>
        </li>`
      )
      .join("");

    renderRecordDetail(selectedRecordIndex);
  }

  function renderRecordDetail(idx) {
    const r = recordsData[idx];
    if (!r) return;
    document.getElementById("recordDetailTitle").textContent = `${r.date} の位置軌跡と対応記録`;
    const badge = document.getElementById("recordDetailBadge");
    badge.className = `day-count ${r.alertCount === 0 ? "zero" : "nonzero"}`;
    badge.textContent = r.alertCount === 0 ? "接近 0 回（命令遵守）" : `接近 ${r.alertCount} 回（対応記録あり）`;

    document.getElementById("recordDetailSummary").innerHTML =
      r.alertCount === 0
        ? `<strong>命令遵守の証明：</strong>この日は一度も禁止距離（${config.alertDist}m）に近づいていません（最小距離 約 ${r.minDist}m）。被害者の証言だけに頼らず、加害していない事実も客観的な記録で示せます。`
        : `<strong>接近記録あり：</strong>禁止距離（${config.alertDist}m）への進入が ${r.alertCount} 回記録されています。位置の跡とセンターの対応履歴は別環境へ二重保管され、警察・裁判所への証拠として利用できます。`;

    const svg = document.getElementById("recordMapSvg");
    const v = { x: 400, y: 270 };
    const warnR = config.warnDist / METERS_PER_PX;
    const alertR = config.alertDist / METERS_PER_PX;
    const pts = r.trail.map((p) => `${p.x},${p.y}`).join(" ");

    svg.innerHTML = `
      ${buildFictionalMapBaseMarkup(800, 420)}
      <circle cx="${v.x}" cy="${v.y}" r="${warnR}" fill="rgba(217,119,6,0.06)" stroke="#d97706" stroke-width="1.6" stroke-dasharray="7 5" />
      <circle cx="${v.x}" cy="${v.y}" r="${alertR}" fill="rgba(185,28,28,0.09)" stroke="#b91c1c" stroke-width="1.8" />
      <polyline points="${pts}" fill="none" stroke="${r.alertCount === 0 ? "#1b6b48" : "#b91c1c"}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />
      ${r.trail
        .map(
          (p, i) =>
            `<circle cx="${p.x}" cy="${p.y}" r="${i === 0 || i === r.trail.length - 1 ? 5.5 : 3.8}" fill="${r.alertCount === 0 ? "#1b6b48" : "#b91c1c"}" stroke="#fff" stroke-width="1.8" />`
        )
        .join("")}
      <circle cx="${v.x}" cy="${v.y}" r="8.5" fill="#1b4965" stroke="#fff" stroke-width="2.2" />
      <rect x="${v.x - 36}" y="${v.y + 13}" width="72" height="16" rx="3" fill="rgba(255,255,255,0.92)" />
      <text x="${v.x}" y="${v.y + 25}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#14202b">被害者エリア</text>
    `;

    const labels = { safe: "遵守", warn: "予告", danger: "接近", lost: "途絶", action: "対応" };
    document.getElementById("recordDetailEvents").innerHTML = r.events
      .map(
        (ev) => `
        <li class="log-item">
          <span class="log-time">${ev.time}</span>
          <span class="log-tag ${ev.type}">${labels[ev.type] || "記録"}</span>
          <span>${ev.message}</span>
        </li>`
      )
      .join("");
  }

  // =========================================================================
  // 実地GPSモード（単一フラットアプリ面・カード入れ子ゼロ）
  // =========================================================================
  async function checkServerAvailable() {
    if (window.location.protocol === "file:") return false;
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  async function startLiveMode() {
    live.room = (document.getElementById("inputRoomId").value || "DEMO-01").trim().toUpperCase();
    live.active = true;
    live.serverAvailable = await checkServerAvailable();

    document.getElementById("liveModeBadge").textContent =
      live.serverAvailable ? `ルーム ${live.room}` : `ローカル ${live.room}`;
    document.getElementById("liveConnectionInfo").textContent = live.serverAvailable
      ? `接続状態：オンライン連携中（ルーム ${live.room} / メモリ保持のみ）`
      : "接続状態：ローカル動作中（同一ブラウザの別タブ間で同期可能）";

    if ("BroadcastChannel" in window) {
      if (live.channel) live.channel.close();
      live.channel = new BroadcastChannel(`stalker-alert-${live.room}`);
      live.channel.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === "location") {
          live.localRoomState[msg.role] = msg.payload;
          renderLiveViewport();
        } else if (msg.type === "clear") {
          live.localRoomState = { victim: null, offender: null, logs: [], alertState: "safe" };
          renderLiveViewport();
        }
      };
    }

    if (live.role === "victim" || live.role === "offender") {
      if (!navigator.geolocation) {
        showToast("このブラウザは位置情報取得に対応していません");
      } else {
        live.watchId = navigator.geolocation.watchPosition(
          (pos) => {
            sendLiveLocation({
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy: Math.round(pos.coords.accuracy || 0),
              ts: Date.now(),
            });
          },
          (err) => {
            renderLiveViewport(`位置情報の取得に失敗しました（${err.message}）。ブラウザの位置情報許可を確認してください。`);
          },
          { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
        );
      }
    }

    clearInterval(live.pollTimer);
    live.pollTimer = setInterval(pollLiveState, 1600);
    renderLiveViewport();
  }

  function stopLiveMode() {
    live.active = false;
    if (live.watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(live.watchId);
      live.watchId = null;
    }
    clearInterval(live.pollTimer);
    if (live.channel) {
      live.channel.close();
      live.channel = null;
    }
    document.getElementById("liveModeBadge").textContent = "待機中";
    renderLiveViewport();
  }

  async function sendLiveLocation(payload) {
    // 微小ゆらぎのスロットリング（前回送信から2秒未満かつ移動1.5m未満なら通信を間引いてトンネル渋滞を防ぐ）
    const prev = live.lastSentPayload;
    if (prev && payload.ts - prev.ts < 2000) {
      const moved = haversineMeters(prev.lat, prev.lng, payload.lat, payload.lng);
      if (moved < 2) return;
    }
    live.lastSentPayload = payload;
    live.localRoomState[live.role] = payload;
    if (live.channel) {
      live.channel.postMessage({ type: "location", role: live.role, payload });
    }
    if (live.serverAvailable && !live.sendInFlight) {
      live.sendInFlight = true;
      try {
        const res = await fetch("/api/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room: live.room,
            role: live.role,
            ...payload,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (live.role !== "offender") {
            applyServerLiveState(data);
          }
        }
      } catch (_) {
      } finally {
        live.sendInFlight = false;
      }
    }
    renderLiveViewport();
  }

  async function pollLiveState() {
    if (!live.active || !live.serverAvailable || live.pollInFlight) return;
    if (live.role === "offender") return;
    live.pollInFlight = true;
    try {
      const res = await fetch(
        `/api/state?room=${encodeURIComponent(live.room)}&role=${encodeURIComponent(live.role)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = await res.json();
        applyServerLiveState(data);
        renderLiveViewport();
      }
    } catch (_) {
    } finally {
      live.pollInFlight = false;
    }
  }

  function applyServerLiveState(data) {
    if (data.config) {
      config.warnDist = Number(data.config.warnDist) || config.warnDist;
      config.alertDist = Number(data.config.alertDist) || config.alertDist;
      config.releaseBuf = Number(data.config.releaseBuf) ?? config.releaseBuf;
      config.lostSec = Number(data.config.lostSec) || config.lostSec;
    }
    if (data.victim !== undefined) live.localRoomState.victim = data.victim;
    if (data.offender !== undefined) live.localRoomState.offender = data.offender;
    if (data.logs !== undefined) live.localRoomState.logs = data.logs;
    if (data.alertState !== undefined) {
      if (data.alertState !== live.lastAlertState && data.alertState === "alert") {
        playTone("danger");
        if (navigator.vibrate) navigator.vibrate([250, 100, 250]);
      }
      live.lastAlertState = data.alertState;
      live.localRoomState.alertState = data.alertState;
    }
  }

  async function clearLiveData() {
    live.localRoomState = { victim: null, offender: null, logs: [], alertState: "safe" };
    if (live.channel) live.channel.postMessage({ type: "clear" });
    if (await checkServerAvailable()) {
      try {
        await fetch("/api/clear", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: live.room }),
        });
      } catch (_) {}
    }
    renderLiveViewport();
    showToast("実地テストの位置データを消去しました");
  }

  function renderLiveViewport(errorMsg = "") {
    const surface = document.getElementById("liveAppSurface");
    const vp = document.getElementById("liveRoleViewport");
    const title = document.getElementById("livePanelTitle");

    surface.classList.remove("is-alert", "is-lost");

    // 1) 加害者ロール：一切の接近通知・距離を表示しない静かな専用送信画面
    if (live.role === "offender") {
      title.textContent = "位置送信端末";
      const me = live.localRoomState.offender;
      vp.innerHTML = `
        <div class="live-hero-state">
          <div class="offender-state-line ${live.active ? "" : "stopped"}" style="font-size:1.25rem;">
            <span class="dot-live"></span>
            <span>${live.active ? (me ? "位置を送っています" : "GPSを測位しています") : "送信待機中"}</span>
          </div>
          <p class="live-hero-sub">監視センターへ位置情報のみを送信します</p>
          ${errorMsg ? `<p style="color:var(--alert); font-size:0.82rem; margin:8px 0 0;">${errorMsg}</p>` : ""}
        </div>

        <div class="live-footer-controls">
          <div class="live-kv-clean">
            <div class="live-kv-line"><span>ルームID</span><strong>${live.room}</strong></div>
            <div class="live-kv-line"><span>GPS測位</span><strong>${me ? "測位済（±" + me.accuracy + " m）" : live.active ? "取得中" : "未開始"}</strong></div>
            <div class="live-kv-line"><span>最終送信</span><strong>${me ? nowTimeStr() : "--:--:--"}</strong></div>
          </div>
          ${
            !live.active
              ? `<button class="btn-cta-large" type="button" onclick="window.__toggleLive(true)">GPS送信を開始</button>`
              : `<button class="btn-stop-quiet" type="button" onclick="window.__toggleLive(false)">送信を停止</button>`
          }
        </div>
      `;
      return;
    }

    const v = live.localRoomState.victim;
    const o = live.localRoomState.offender;
    const now = Date.now();
    const offenderLost = Boolean(o && now - o.ts > config.lostSec * 1000);
    const dist = v && o ? haversineMeters(v.lat, v.lng, o.lat, o.lng) : null;
    const state =
      dist !== null
        ? evaluateAlertState(dist, live.localRoomState.alertState, offenderLost)
        : offenderLost
        ? "lost"
        : "safe";
    live.localRoomState.alertState = state;

    // 2) 被害者ロール：本物の専用防犯アプリ画面（単一フラット面・カード入れ子ゼロ）
    if (live.role === "victim") {
      title.textContent = "ストーカー接近通知";
      if (state === "alert") surface.classList.add("is-alert");
      else if (state === "lost") surface.classList.add("is-lost");

      const iconSvg = state === "alert" ? ICON_SVG.alert : state === "lost" ? ICON_SVG.lost : ICON_SVG.safe;
      const heading =
        state === "alert"
          ? "近づいています"
          : state === "lost"
          ? "対象者の位置が確認できません"
          : "今は近くにいません";
      const sub =
        state === "alert"
          ? `接近距離（${config.alertDist}m）内を検知しました。安全な場所へ移動してください。`
          : state === "lost"
          ? "端末の外れ・電池切れの可能性があります。監視センターが確認中です。"
          : "端末の外れ・停止時も通知します";

      vp.innerHTML = `
        <div class="live-hero-state">
          <div class="live-hero-mark" aria-hidden="true">${iconSvg}</div>
          <h3 class="live-hero-heading">${heading}</h3>
          <p class="live-hero-sub">${sub}</p>
          ${
            state === "alert" || state === "lost"
              ? `<button class="btn-center-call" style="max-width:280px; margin-top:8px;" type="button" onclick="window.__liveAction('victim_call')">センター直結</button>`
              : ""
          }
          ${errorMsg ? `<p style="color:var(--alert); font-size:0.82rem; margin:8px 0 0;">${errorMsg}</p>` : ""}
        </div>

        <div class="live-footer-controls">
          <div class="live-kv-clean">
            <div class="live-kv-line">
              <span>この端末のGPS</span>
              <strong>${v ? "測位済（±" + v.accuracy + " m）" : live.active ? "測位中" : "未開始"}</strong>
            </div>
            <div class="live-kv-line">
              <span>監視ステータス</span>
              <strong>${o ? "対象者GPSと接続済（基準 " + config.alertDist + " m）" : "対象者端末の接続待ち"}</strong>
            </div>
          </div>
          ${
            !live.active
              ? `<button class="btn-cta-large" type="button" onclick="window.__toggleLive(true)">GPS計測を開始</button>`
              : `<button class="btn-stop-quiet" type="button" onclick="window.__toggleLive(false)">計測を停止</button>`
          }
        </div>
      `;
      return;
    }

    // 3) 監視センター（実地GPSリアルタイム監視）
    title.textContent = "監視センター（実地GPS）";
    vp.style.maxWidth = "none";
    const levelClass =
      state === "alert" ? "level-danger" : state === "warn" ? "level-warn" : state === "lost" ? "level-lost" : "";
    const statusText =
      state === "alert"
        ? "接近警報（禁止距離内）"
        : state === "warn"
        ? "予告警報（監視強化）"
        : state === "lost"
        ? "通信途絶（異常警報）"
        : "平常監視中";

    vp.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:16px; width:100%;">
        <div>
          <div class="distance-row">
            <div>
              <span style="font-size:0.82rem; color:var(--ink-2);">実測GPS距離 </span>
              <span class="distance-value ${state === "alert" ? "is-danger" : state === "warn" ? "is-warn" : ""}">
                ${dist !== null ? dist + " m" : "2台の接続待ち"}
              </span>
            </div>
            <span class="distance-thresholds num">予告 ${config.warnDist}m / 接近 ${config.alertDist}m / 解除 +${config.releaseBuf}m</span>
          </div>
        </div>

        <div class="status-banner ${levelClass}">
          <div class="status-head-row">
            <span class="status-title">${statusText}</span>
            <span class="num" style="font-size:0.78rem; color:var(--ink-2);">
              被害者：${v ? "±" + v.accuracy + "m" : "未接続"} / 加害者：${o ? "±" + o.accuracy + "m" : "未接続"}
            </span>
          </div>
          <div class="center-actions">
            <button class="btn-police" type="button" onclick="window.__liveAction('police')">警察へ連絡</button>
            <span class="btn-action-note">デモでは記録のみ保存（実発信なし）</span>
          </div>
        </div>

        <div class="log-section">
          <div class="log-head"><span>実地テスト 対応ログ（メモリ保持のみ）</span></div>
          <ul class="log-list">
            ${
              (live.localRoomState.logs || []).length
                ? live.localRoomState.logs
                    .map(
                      (l) => `<li class="log-item"><span class="log-time">${l.time}</span><span class="log-tag action">記録</span><span>${l.message}</span></li>`
                    )
                    .join("")
                : `<li class="log-item" style="color:var(--ink-3);">まだイベントはありません</li>`
            }
          </ul>
        </div>

        <div>
          ${
            !live.active
              ? `<button class="btn-cta-large" type="button" onclick="window.__toggleLive(true)">リアルタイム監視を開始</button>`
              : `<button class="btn-stop-quiet" type="button" onclick="window.__toggleLive(false)">監視を停止</button>`
          }
        </div>
      </div>
    `;
  }

  window.__toggleLive = function (shouldStart) {
    if (shouldStart) startLiveMode();
    else stopLiveMode();
  };

  window.__liveAction = async function (kind) {
    const msg =
      kind === "victim_call"
        ? "被害者スマホから「センター直結」通報を記録しました（デモ・実発信なし）"
        : "監視センターから警察への連絡を記録しました（デモ・実発信なし）";
    live.localRoomState.logs.unshift({ time: nowTimeStr(), message: msg });
    if (live.serverAvailable) {
      try {
        await fetch("/api/action", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: live.room, kind, message: msg }),
        });
      } catch (_) {}
    }
    showToast(msg);
    renderLiveViewport();
  };

  // =========================================================================
  // イベントバインド・初期化
  // =========================================================================
  function initUI() {
    function switchMainView(target) {
      document.body.classList.remove("standalone-live");
      document.querySelectorAll(".nav-tab").forEach((t) => {
        const active = t.dataset.view === target;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", active ? "true" : "false");
      });
      document.querySelectorAll(".view-section").forEach((sec) => {
        sec.classList.toggle("active", sec.id === `view-${target}`);
      });
      if (target === "records") renderRecordsSummary();
      if (target === "live") renderLiveViewport();
    }

    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => switchMainView(tab.dataset.view));
    });

    document.getElementById("btnGoRecordsFromCenter").addEventListener("click", () => {
      switchMainView("records");
    });

    // スマホ用 3画面プレゼン スイッチャー
    document.querySelectorAll("[data-pres-pane]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pane = btn.dataset.presPane;
        sim.mobilePane = pane;
        document.querySelectorAll("[data-pres-pane]").forEach((b) => {
          b.classList.toggle("active", b.dataset.presPane === pane);
        });
        document.querySelectorAll(".pres-pane").forEach((el) => {
          el.classList.toggle("mobile-active", el.dataset.paneId === pane);
        });
      });
    });

    // シナリオ操作
    document.querySelectorAll(".btn-scenario").forEach((btn) => {
      btn.addEventListener("click", () => loadScenario(btn.dataset.scenario, true));
    });
    document.getElementById("btnPlayPause").addEventListener("click", () => {
      if (sim.playing) pausePlayback();
      else startPlayback();
    });
    document.getElementById("btnResetScenario").addEventListener("click", () => {
      loadScenario(sim.scenario, false);
    });
    document.getElementById("selectSpeed").addEventListener("change", (e) => {
      sim.speed = Number(e.target.value) || 1;
    });

    // 被害者スマホ操作
    document.getElementById("chkVictimShowMap").addEventListener("change", (e) => {
      sim.victimShowMap = e.target.checked;
      updatePresentationUI(false);
    });
    document.getElementById("btnVictimCallCenter").addEventListener("click", () => {
      sim.victimCalledCenter = true;
      addSimLog("action", "被害者スマホの「センター直結」が押されました（デモ・実発信なし）。");
      showToast("監視センターへの直結通報を記録しました");
      updatePresentationUI(false);
    });

    // 監視センター対応ボタン
    document.getElementById("btnCenterCallPolice").addEventListener("click", () => {
      addSimLog("action", "監視センターから警察へ連絡しました（デモ・実発信なし）。");
      showToast("警察への連絡を記録しました");
    });

    // 加害者端末：通信途絶シミュレーション
    document.getElementById("chkSimulateSignalLost").addEventListener("change", (e) => {
      sim.signalLost = e.target.checked;
      updatePresentationUI(true);
    });

    // 記録リスト選択
    document.getElementById("recordDayList").addEventListener("click", (e) => {
      const li = e.target.closest(".day-item");
      if (!li) return;
      selectedRecordIndex = Number(li.dataset.recIdx);
      renderRecordsSummary();
    });

    // 実地GPS：設定ドロワー開閉（スマホ＆専用アプリ全画面モード用）
    const liveSidebar = document.getElementById("liveSidebar");
    const liveBackdrop = document.getElementById("liveDrawerBackdrop");
    function setLiveDrawer(open) {
      liveSidebar.classList.toggle("drawer-open", open);
      liveBackdrop.classList.toggle("open", open);
    }
    document.getElementById("btnOpenLiveDrawer").addEventListener("click", () => setLiveDrawer(true));
    document.getElementById("btnCloseLiveDrawer").addEventListener("click", () => setLiveDrawer(false));
    liveBackdrop.addEventListener("click", () => setLiveDrawer(false));

    document.getElementById("btnExitStandalone").addEventListener("click", () => {
      setLiveDrawer(false);
      switchMainView("presentation");
    });

    // 実地GPS：役割選択
    document.querySelectorAll("[data-live-role]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const newRole = btn.dataset.liveRole;
        live.role = newRole;
        document.getElementById("liveRoleViewport").style.maxWidth = newRole === "center" ? "none" : "480px";
        document.querySelectorAll("[data-live-role]").forEach((b) => {
          b.classList.toggle("active", b.dataset.liveRole === newRole);
        });
        setLiveDrawer(false);
        if (live.active) {
          stopLiveMode();
          startLiveMode();
        } else {
          renderLiveViewport();
        }
      });
    });

    document.getElementById("inputRoomId").addEventListener("input", (e) => {
      live.room = (e.target.value || "DEMO-01").trim().toUpperCase();
      if (!live.active) renderLiveViewport();
    });

    document.getElementById("btnClearLiveData").addEventListener("click", () => {
      clearLiveData();
      setLiveDrawer(false);
    });

    // 設定モーダル
    const modal = document.getElementById("settingsModal");
    const rWarn = document.getElementById("rangeWarnDist");
    const rAlert = document.getElementById("rangeAlertDist");
    const rBuf = document.getElementById("rangeReleaseBuf");
    const rLost = document.getElementById("rangeLostSec");
    const cSound = document.getElementById("chkSoundEnabled");

    function syncModalLabels() {
      if (Number(rWarn.value) <= Number(rAlert.value)) {
        rWarn.value = String(Number(rAlert.value) + 20);
      }
      document.getElementById("valWarnDist").textContent = `${rWarn.value} m`;
      document.getElementById("valAlertDist").textContent = `${rAlert.value} m`;
      document.getElementById("valReleaseBuf").textContent = `+${rBuf.value} m`;
      document.getElementById("valLostSec").textContent = `${rLost.value} 秒`;
    }

    [rWarn, rAlert, rBuf, rLost].forEach((el) => el.addEventListener("input", syncModalLabels));

    function openSettingsModal() {
      setLiveDrawer(false);
      rWarn.value = String(config.warnDist);
      rAlert.value = String(config.alertDist);
      rBuf.value = String(config.releaseBuf);
      rLost.value = String(config.lostSec);
      cSound.checked = config.soundEnabled;
      syncModalLabels();
      modal.classList.add("open");
    }

    document.getElementById("btnOpenSettings").addEventListener("click", openSettingsModal);
    document.getElementById("btnOpenSettingsMobile").addEventListener("click", openSettingsModal);
    document.getElementById("btnOpenSettingsFromDrawer").addEventListener("click", openSettingsModal);

    document.getElementById("btnCloseSettings").addEventListener("click", () => modal.classList.remove("open"));
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.classList.remove("open");
    });

    document.getElementById("btnResetSettings").addEventListener("click", () => {
      rWarn.value = String(DEFAULT_CONFIG.warnDist);
      rAlert.value = String(DEFAULT_CONFIG.alertDist);
      rBuf.value = String(DEFAULT_CONFIG.releaseBuf);
      rLost.value = String(DEFAULT_CONFIG.lostSec);
      cSound.checked = DEFAULT_CONFIG.soundEnabled;
      syncModalLabels();
    });

    document.getElementById("btnApplySettings").addEventListener("click", async () => {
      config.warnDist = Number(rWarn.value);
      config.alertDist = Number(rAlert.value);
      config.releaseBuf = Number(rBuf.value);
      config.lostSec = Number(rLost.value);
      config.soundEnabled = cSound.checked;
      modal.classList.remove("open");
      updatePresentationUI(true);
      renderRecordsSummary();
      renderLiveViewport();
      if (await checkServerAvailable()) {
        try {
          await fetch("/api/config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ room: live.room, config }),
          });
        } catch (_) {}
      }
      showToast(`設定を更新しました（予告 ${config.warnDist}m / 接近 ${config.alertDist}m）`);
    });

    // URLパラメータ起動（被害者・加害者専用URL時は本物の専用アプリ全画面モードで起動！）
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "live") {
      const role = params.get("role");
      const room = params.get("room");
      if (room) {
        live.room = room.trim().toUpperCase();
        document.getElementById("inputRoomId").value = live.room;
      }
      if (role && ["victim", "offender", "center"].includes(role)) {
        live.role = role;
        document.getElementById("liveRoleViewport").style.maxWidth = role === "center" ? "none" : "480px";
        document.querySelectorAll("[data-live-role]").forEach((b) => {
          b.classList.toggle("active", b.dataset.liveRole === role);
        });
      }
      switchMainView("live");
      if (role === "victim" || role === "offender") {
        document.body.classList.add("standalone-live");
      }
    }

    initMapDragging();
    loadScenario("approach", false);
    renderRecordsSummary();
    renderLiveViewport();

    function updatePhoneClocks() {
      const hm = nowTimeStr().slice(0, 5);
      document.querySelectorAll(".phone-clock").forEach((el) => {
        el.textContent = hm;
      });
    }
    updatePhoneClocks();
    setInterval(updatePhoneClocks, 15000);
  }

  document.addEventListener("DOMContentLoaded", initUI);
})();
