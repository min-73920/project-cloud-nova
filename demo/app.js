/* ==========================================================================
   ストーカー接近通知 — デモアプリケーション本体 (完全オフライン対応)
   - 場面1: 3画面同時プレゼンモード（シナリオ自動再生＋地図ドラッグ＋設定変更）
   - 場面2: 実地GPSモード（Geolocation API + Haversine距離計算 + オンメモリ消去）
   - 場面3: 外部CDN/地図APIゼロで file:// 直開きでも完全動作
   ========================================================================== */

(function () {
  "use strict";

  // 1px = 1.25m (マップ 800x500px = 1000m x 625m の架空エリア「みどり市 桜ヶ丘」)
  const METERS_PER_PX = 1.25;

  // 設定（docs/spec.md 5章の初期値・変更可能）
  const DEFAULT_CONFIG = {
    warnDist: 300,
    alertDist: 100,
    releaseBuf: 20,
    lostSec: 30,
    soundEnabled: true,
  };

  let config = { ...DEFAULT_CONFIG };

  // プレゼンモード状態
  const sim = {
    scenario: "approach",
    playing: false,
    speed: 1,
    progress: 0, // 0..1
    victim: { x: 400, y: 310 },
    offender: { x: 160, y: 80 },
    trail: [],
    signalLost: false,
    alertState: "safe", // "safe" | "warn" | "alert" | "lost"
    victimShowMap: false,
    victimCalledCenter: false,
    autoCalledOffenderInScenario: false,
    draggingTarget: null, // "victim" | "offender" | null
    logs: [],
    todayAlertCount: 0,
    rafId: null,
    lastFrameTime: 0,
    battery: 84,
  };

  // シナリオ定義（架空の街「みどり市 桜ヶ丘」内の移動経路）
  const SCENARIOS = {
    approach: {
      name: "接近する日（予告→接近→電話→離脱）",
      durationSec: 20,
      victimStart: { x: 400, y: 310 },
      path: [
        { t: 0.0, x: 120, y: 70 },
        { t: 0.25, x: 245, y: 175 }, // 予告距離(300m)進入
        { t: 0.45, x: 345, y: 270 }, // 接近距離(100m)進入
        { t: 0.58, x: 355, y: 280 }, // センターから電話・立ち止まり
        { t: 0.78, x: 240, y: 165 }, // 離脱開始・接近解除
        { t: 1.0, x: 110, y: 65 },   // 安全圏へ完全離脱
      ],
      narration: (p, state) => {
        if (p === 0) return "シナリオ①：「▶ 再生」を押すと、接近検知から監視センターの対応・離脱までを自動で実演します。";
        if (state === "alert") {
          if (sim.autoCalledOffenderInScenario) {
            return "【監視センターが対応】センターから加害者へ電話して離れるよう要請中。被害者スマホには接近警告が出ていますが、加害者端末には通知が出ません。";
          }
          return `【接近距離（${config.alertDist}m）に進入】被害者が目撃する前にスマホへ「近づいています」と通知！加害者側には一切通知が出ません。`;
        }
        if (state === "warn") {
          if (sim.autoCalledOffenderInScenario || p >= 0.58) {
            return `【接近解除・離脱中】接近距離＋${config.releaseBuf}mより離れたため、被害者スマホは「今は近くにいません」に戻りました。センターは予告圏外へ離れるまで監視を続けます。`;
          }
          return `【予告距離（${config.warnDist}m）に進入】センターに黄警報が出ます。被害者にはまだ通知せず、センターが先回りで注視します。`;
        }
        if (p >= 0.6) {
          return "【安全圏へ完全離脱】予告距離の外へ離れ平常監視に戻りました。接近から離脱までの全経緯が記録に残ります。";
        }
        return "加害者が桜ヶ丘駅北側から移動中。まだ予告距離の外なので、被害者は安心して過ごせています。";
      },
    },
    safe_day: {
      name: "近づかない日（接近 0 回・安心の記録）",
      durationSec: 14,
      victimStart: { x: 400, y: 310 },
      path: [
        { t: 0.0, x: 100, y: 75 },
        { t: 0.35, x: 350, y: 55 },
        { t: 0.7, x: 650, y: 80 },
        { t: 1.0, x: 720, y: 190 },
      ],
      narration: (p) => {
        if (p === 0) return "シナリオ②：1日を通して近づかなかった日。通知が来ない日は安心して外に出られ、記録にも「0回」が残ります。";
        if (p < 0.95) return "加害者は北側の別エリアを移動中。被害者スマホは「今は近くにいません」のまま、穏やかに過ごせます。";
        return "【本日の記録：接近 0 回】「命令を守っていた」ことが客観的な位置記録で証明されます（記録・証明タブで確認可能）。";
      },
    },
    signal_lost: {
      name: "端末の外れ・電池切れ（通信途絶）",
      durationSec: 14,
      victimStart: { x: 400, y: 310 },
      path: [
        { t: 0.0, x: 160, y: 110 },
        { t: 0.25, x: 190, y: 120 },
        { t: 0.8, x: 190, y: 120 }, // 途絶中
        { t: 1.0, x: 170, y: 105 }, // 復帰
      ],
      narration: (p) => {
        if (p === 0) return "シナリオ③：加害者端末の外れ・電池切れを再現。「外れや停止も知らせる」からこそ、通知が来ない日を信じられます。";
        if (p < 0.25) return "平常監視中。ここで加害者端末の送信が途絶えます…";
        if (p < 0.82) return "【通信途絶（30秒経過想定）】被害者に「加害者の位置が確認できません」、センターに灰警報が出ます。";
        return "【通信復帰】充電・再装着が確認され、平常監視に戻りました。途絶時刻も記録に残ります。";
      },
    },
  };

  // 直近14日間の架空記録データ（並木先生が重視した「0回＝命令遵守」を見せる）
  const recordsData = buildInitialRecords();
  let selectedRecordIndex = 0;

  // 実地GPSモード状態
  const live = {
    active: false,
    role: "victim", // "victim" | "offender" | "center"
    room: "DEMO-01",
    watchId: null,
    pollTimer: null,
    serverAvailable: false,
    channel: null,
    localRoomState: {
      victim: null,
      offender: null,
      logs: [],
      alertState: "safe",
    },
    lastAlertState: "safe",
    victimShowMap: false,
  };

  // Web Audio API (外部音源不要)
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
    } catch (_) {
      // ブラウザの自動再生制限時は無音で継続
    }
  }

  // =========================================================================
  // ユーティリティ
  // =========================================================================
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
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.round(Math.hypot(dx, dy) * METERS_PER_PX);
  }

  // 実GPS用の Haversine 距離計算（メートル）
  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  // 警報状態判定（docs/spec.md 5章準拠・解除バッファ対応）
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
  // 監視センター風マップ描画（完全オフライン SVG・街区／細街路／線路／川）
  // =========================================================================
  function buildFictionalMapBaseMarkup(width, height) {
    return `
      <rect x="0" y="0" width="${width}" height="${height}" fill="#ebeef1" />

      <!-- 街区（建物ブロックの淡いシルエット） -->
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

      <!-- 桜ヶ丘公園（緑地＋遊歩道） -->
      <rect x="${width * 0.64}" y="${height * 0.05}" width="${width * 0.30}" height="${height * 0.28}" rx="12" fill="#d7eadc" stroke="#bcd9c4" stroke-width="1.2" />
      <path d="M ${width * 0.66} ${height * 0.19} Q ${width * 0.78} ${height * 0.12}, ${width * 0.91} ${height * 0.24}" fill="none" stroke="#eff7f1" stroke-width="3" stroke-dasharray="4 3" />

      <!-- 細街路グリッド -->
      <g stroke="#f7f9fa" stroke-width="3">
        <line x1="0" y1="${height * 0.16}" x2="${width * 0.63}" y2="${height * 0.16}" />
        <line x1="0" y1="${height * 0.48}" x2="${width}" y2="${height * 0.48}" />
        <line x1="0" y1="${height * 0.74}" x2="${width}" y2="${height * 0.74}" />
        <line x1="${width * 0.13}" y1="0" x2="${width * 0.13}" y2="${height}" />
        <line x1="${width * 0.39}" y1="0" x2="${width * 0.39}" y2="${height}" />
        <line x1="${width * 0.63}" y1="${height * 0.33}" x2="${width * 0.63}" y2="${height}" />
        <line x1="${width * 0.88}" y1="${height * 0.33}" x2="${width * 0.88}" y2="${height}" />
      </g>

      <!-- さくら川 -->
      <path d="M 0 ${height * 0.88} Q ${width * 0.32} ${height * 0.77}, ${width * 0.64} ${height * 0.90} T ${width} ${height * 0.82}"
            fill="none" stroke="#bddbf0" stroke-width="24" stroke-linecap="round" />
      <path d="M 0 ${height * 0.88} Q ${width * 0.32} ${height * 0.77}, ${width * 0.64} ${height * 0.90} T ${width} ${height * 0.82}"
            fill="none" stroke="#d4e8f7" stroke-width="14" stroke-linecap="round" />

      <!-- 主要幹線道路（縁取り＋路面） -->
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

      <!-- 鉄道路線（さくら線） -->
      <line x1="0" y1="${height * 0.19}" x2="${width * 0.64}" y2="${height * 0.19}" stroke="#64748b" stroke-width="4" />
      <line x1="0" y1="${height * 0.19}" x2="${width * 0.64}" y2="${height * 0.19}" stroke="#ffffff" stroke-width="2" stroke-dasharray="10 10" />

      <!-- 駅ホーム＆地名ラベル（白縁取りで控えめに配置） -->
      <rect x="${width * 0.05}" y="${height * 0.17}" width="56" height="16" rx="3" fill="#475569" />
      <text x="${width * 0.05 + 28}" y="${height * 0.17 + 11.5}" text-anchor="middle" font-size="9.5" fill="#ffffff" font-weight="700">桜ヶ丘駅</text>

      <text x="${width * 0.79}" y="${height * 0.19}" text-anchor="middle" font-size="11.5" fill="#3a6b4c" font-weight="700"
            style="paint-order:stroke; stroke:rgba(255,255,255,0.85); stroke-width:3px;">桜ヶ丘公園</text>

      <text x="${width * 0.63}" y="${height * 0.60}" text-anchor="middle" font-size="10.5" fill="#526575" font-weight="700"
            style="paint-order:stroke; stroke:rgba(255,255,255,0.9); stroke-width:3px;">みどり商店街</text>

      <text x="${width * 0.20}" y="${height * 0.87}" text-anchor="middle" font-size="10" fill="#3b76a3" font-weight="700"
            style="paint-order:stroke; stroke:rgba(255,255,255,0.8); stroke-width:2.5px;">さくら川</text>

      <!-- スケールバー（100m = 80px） -->
      <g transform="translate(${width - 110}, ${height - 22})">
        <rect x="-8" y="-14" width="98" height="20" rx="3" fill="rgba(255,255,255,0.88)" />
        <line x1="0" y1="0" x2="80" y2="0" stroke="#1f536e" stroke-width="2.5" />
        <line x1="0" y1="-4" x2="0" y2="4" stroke="#1f536e" stroke-width="1.8" />
        <line x1="80" y1="-4" x2="80" y2="4" stroke="#1f536e" stroke-width="1.8" />
        <text x="40" y="-4" text-anchor="middle" font-size="9.5" fill="#1f536e" font-weight="700">100 m</text>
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
        ? "#c02626"
        : sim.alertState === "warn"
        ? "#b45309"
        : sim.alertState === "lost"
        ? "#6b7280"
        : "#64748b";

    // ピン同士が近いときもラベルが重ならないように上下・左右へオフセット
    const offenderAbove = o.y <= v.y;
    const vLabelY = offenderAbove ? v.y + 26 : v.y - 18;
    const oLabelY = offenderAbove ? o.y - 18 : o.y + 26;
    const oLabelText = sim.signalLost ? "加害者(最終)" : "加害者";

    svg.innerHTML = `
      ${buildFictionalMapBaseMarkup(800, 500)}
      <!-- 予告・接近ゾーン（被害者中心） -->
      <circle cx="${v.x}" cy="${v.y}" r="${warnR}" fill="rgba(234, 179, 8, 0.08)" stroke="#eab308" stroke-width="1.8" stroke-dasharray="7 5" />
      <circle cx="${v.x}" cy="${v.y}" r="${alertR}" fill="rgba(220, 38, 38, 0.11)" stroke="#dc2626" stroke-width="2" />
      <!-- 加害者の移動軌跡 -->
      ${
        trailPoints
          ? `<polyline points="${trailPoints}" fill="none" stroke="rgba(192, 38, 38, 0.45)" stroke-width="2.8" stroke-dasharray="5 4" />`
          : ""
      }
      <!-- 2点間の距離ライン -->
      <line x1="${v.x}" y1="${v.y}" x2="${o.x}" y2="${o.y}" stroke="${lineColor}" stroke-width="1.8" stroke-dasharray="4 4" />
      ${
        Math.hypot(v.x - o.x, v.y - o.y) > 55
          ? `<g transform="translate(${midX}, ${midY})">
               <rect x="-30" y="-10" width="60" height="20" rx="4" fill="rgba(255,255,255,0.94)" stroke="${lineColor}" stroke-width="1.2" />
               <text x="0" y="3.5" text-anchor="middle" font-size="10.5" font-weight="800" fill="${lineColor}">
                 ${sim.signalLost ? "途絶中" : dist + " m"}
               </text>
             </g>`
          : ""
      }
      <!-- 被害者ピン -->
      <g data-drag="victim" style="cursor:grab;">
        <circle cx="${v.x}" cy="${v.y}" r="16" fill="rgba(31, 83, 110, 0.16)" />
        <circle cx="${v.x}" cy="${v.y}" r="10" fill="#1f536e" stroke="#ffffff" stroke-width="2.8" />
        <rect x="${v.x - 24}" y="${vLabelY - 11}" width="48" height="17" rx="3" fill="rgba(255,255,255,0.9)" />
        <text x="${v.x}" y="${vLabelY + 1.5}" text-anchor="middle" font-size="11" font-weight="800" fill="#163d52">被害者</text>
      </g>
      <!-- 加害者GPSピン -->
      <g data-drag="offender" style="cursor:grab;" opacity="${sim.signalLost ? "0.6" : "1"}">
        <circle cx="${o.x}" cy="${o.y}" r="16" fill="${sim.signalLost ? "rgba(107,114,128,0.2)" : "rgba(220,38,38,0.16)"}" />
        <circle cx="${o.x}" cy="${o.y}" r="10" fill="${sim.signalLost ? "#6b7280" : "#dc2626"}" stroke="#ffffff" stroke-width="2.8" />
        <rect x="${o.x - 32}" y="${oLabelY - 11}" width="64" height="17" rx="3" fill="rgba(255,255,255,0.9)" />
        <text x="${o.x}" y="${oLabelY + 1.5}" text-anchor="middle" font-size="11" font-weight="800" fill="${sim.signalLost ? "#4b5563" : "#b91c1c"}">${oLabelText}</text>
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

    // 被害者を中央(120, 65)に置いた相対表示
    const scale = 0.24;
    const ox = Math.max(14, Math.min(226, 120 + (sim.offender.x - sim.victim.x) * scale));
    const oy = Math.max(14, Math.min(116, 65 + (sim.offender.y - sim.victim.y) * scale));
    const alertR = (config.alertDist / METERS_PER_PX) * scale;

    svg.innerHTML = `
      <rect x="0" y="0" width="240" height="130" fill="#f1f5f9" />
      <circle cx="120" cy="65" r="${alertR}" fill="rgba(220,38,38,0.12)" stroke="#dc2626" stroke-width="1.5" />
      <circle cx="120" cy="65" r="6" fill="#16325c" stroke="#fff" stroke-width="2" />
      <circle cx="${ox}" cy="${oy}" r="6" fill="${sim.signalLost ? "#6b7280" : "#dc2626"}" stroke="#fff" stroke-width="2" />
      <text x="120" y="81" text-anchor="middle" font-size="9" fill="#16325c" font-weight="700">現在地</text>
    `;
    caption.textContent = sim.signalLost
      ? "加害者の位置が確認できません"
      : `加害者までの距離：約 ${dist} m`;
  }

  // =========================================================================
  // プレゼンモード全体のUI更新
  // =========================================================================
  function addSimLog(type, message) {
    const entry = {
      time: nowTimeStr(),
      type, // "safe" | "warn" | "danger" | "lost" | "action"
      message,
    };
    sim.logs.unshift(entry);
    if (sim.logs.length > 40) sim.logs.pop();

    // 本日の記録にも反映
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
      warn: "黄警報",
      danger: "赤警報",
      lost: "灰警報",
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
            `接近距離＋${config.releaseBuf}mより離れたため接近警報を解除（現在 ${dist}m）。被害者画面は「今は近くにいません」に復帰（センターは予告圏内の監視を継続）。`
          );
        } else {
          playTone("warn");
          addSimLog("warn", `予告距離（${config.warnDist}m）に進入（現在 ${dist}m）。センターで監視強化（被害者へはまだ通知せず）。`);
        }
      } else if (nextState === "alert") {
        playTone("danger");
        addSimLog("danger", `接近距離（${config.alertDist}m）に進入（現在 ${dist}m）。被害者スマホへ接近通知を送信！`);
      } else if (nextState === "lost") {
        playTone("lost");
        addSimLog("lost", `加害者端末の位置情報が ${config.lostSec} 秒途絶（端末の外れ・電池切れの疑い）。被害者へ確認不可を通知。`);
      } else if (nextState === "safe") {
        sim.victimCalledCenter = false;
        addSimLog("safe", `予告距離（${config.warnDist}m）の外へ離脱（現在 ${dist}m）。平常監視に戻りました。`);
      }
    }

    // 1) 被害者スマホ画面（企画書 p1・p5 準拠）
    const vFrame = document.getElementById("victimPhoneFrame");
    const vIcon = document.getElementById("victimStatusIcon");
    const vMain = document.getElementById("victimMainMsg");
    const vSub = document.getElementById("victimSubMsg");
    const vBtn = document.getElementById("btnVictimCallCenter");

    vFrame.classList.remove("state-safe", "state-alert", "state-lost");
    if (nextState === "alert") {
      vFrame.classList.add("state-alert");
      vIcon.textContent = "!";
      vMain.textContent = "近づいています";
      vSub.textContent = "安全な場所へ移動してください";
      vBtn.style.display = "block";
      vBtn.textContent = sim.victimCalledCenter ? "センターへ接続済み（記録済）" : "センター直結";
      vBtn.classList.toggle("called", sim.victimCalledCenter);
    } else if (nextState === "lost") {
      vFrame.classList.add("state-lost");
      vIcon.textContent = "?";
      vMain.textContent = "加害者の位置が確認できません";
      vSub.textContent = "外れ・電池切れの可能性。センターが確認中";
      vBtn.style.display = "block";
      vBtn.textContent = sim.victimCalledCenter ? "センターへ接続済み（記録済）" : "センター直結";
      vBtn.classList.toggle("called", sim.victimCalledCenter);
    } else {
      // safe および warn（予告距離では被害者に通知しない：spec.md 5章）
      vFrame.classList.add("state-safe");
      vIcon.textContent = "✓";
      vMain.textContent = "今は近くにいません";
      vSub.textContent = "外れ・停止時も通知";
      vBtn.style.display = "none";
    }
    renderVictimMiniMap(dist);

    // 2) 監視センター（距離・警報・地図）
    const distValEl = document.getElementById("centerDistanceVal");
    const barFill = document.getElementById("distanceBarFill");
    const alertBox = document.getElementById("centerAlertBox");
    const alertBadge = document.getElementById("centerAlertBadge");
    const alertDesc = document.getElementById("centerAlertDesc");
    const signalStatus = document.getElementById("centerSignalStatus");

    distValEl.className = "distance-value";
    barFill.className = "distance-bar-fill";
    alertBox.className = "alert-box";

    document.getElementById("centerThresholdsLabel").textContent =
      `予告（監視強化）${config.warnDist}m / 接近（通知）${config.alertDist}m / 解除（+${config.releaseBuf}m離脱で復帰）`;

    const pct = Math.max(4, Math.min(100, Math.round((1 - dist / 600) * 100)));
    barFill.style.width = `${sim.signalLost ? 100 : pct}%`;

    if (nextState === "lost") {
      distValEl.textContent = "受信途絶";
      distValEl.classList.add("is-lost");
      barFill.classList.add("is-lost");
      alertBox.classList.add("level-lost");
      alertBadge.textContent = "警報（灰）：通信途絶";
      signalStatus.textContent = `GPS受信：途絶（${config.lostSec}秒超過）`;
      alertDesc.textContent = "加害者端末の外れ・電池切れの可能性があります。加害者へ確認電話を行ってください。";
    } else if (nextState === "alert") {
      distValEl.textContent = `${dist} m`;
      distValEl.classList.add("is-danger");
      barFill.classList.add("is-danger");
      alertBox.classList.add("level-danger");
      alertBadge.textContent = "警報（赤）：接近距離内";
      signalStatus.textContent = "GPS受信：正常（1秒間隔）";
      alertDesc.textContent = "被害者スマホに接近通知を送信済み。加害者へ離脱要請の電話をかけ、状況を確認して警察へ連絡してください。";
    } else if (nextState === "warn") {
      distValEl.textContent = `${dist} m`;
      distValEl.classList.add("is-warn");
      barFill.classList.add("is-warn");
      alertBox.classList.add("level-warn");
      alertBadge.textContent = "警報（黄）：予告距離内";
      signalStatus.textContent = "GPS受信：正常（1秒間隔）";
      alertDesc.textContent = "予告距離に入りました。被害者へ通知する前に、加害者へ電話して離れるよう求められます。";
    } else {
      distValEl.textContent = `${dist} m`;
      alertBadge.textContent = "平常監視中";
      signalStatus.textContent = "GPS受信：正常（1秒間隔）";
      alertDesc.textContent = "加害者は予告距離の外側にいます。被害者のスマホには「今は近くにいません」と表示されています。";
    }

    renderCenterMap();

    // 3) 加害者端末（厳守：被害者接近の通知・距離は一切出さない！）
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
      oWear.textContent = "正常（装着中）";
      oBat.textContent = `${sim.battery}%`;
      oSent.textContent = nowTimeStr();
    }

    // ナレーション更新
    const sc = SCENARIOS[sim.scenario];
    if (sc) {
      document.getElementById("narrationText").textContent = sc.narration(sim.progress, nextState);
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

    // ボタンのアクティブ切替
    document.querySelectorAll(".btn-scenario").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.scenario === scenarioKey);
    });

    addSimLog("action", `シナリオ読込：「${sc.name}」`);
    updatePlayButton();
    updatePresentationUI(false);

    if (autoPlay) startPlayback();
  }

  function updatePlayButton() {
    const btn = document.getElementById("btnPlayPause");
    btn.textContent = sim.playing ? "⏸ 一時停止" : "▶ 再生";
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

    // 軌跡を適度な間隔で追加
    const lastTrail = sim.trail[sim.trail.length - 1];
    if (!lastTrail || Math.hypot(lastTrail.x - pos.x, lastTrail.y - pos.y) > 8) {
      sim.trail.push({ x: pos.x, y: pos.y });
    }

    // シナリオ①：接近後にセンターから加害者へ電話する演出
    if (sim.scenario === "approach" && sim.progress >= 0.5 && !sim.autoCalledOffenderInScenario) {
      sim.autoCalledOffenderInScenario = true;
      addSimLog("action", "【センター対応】加害者へ電話し、直ちに離れるよう要請（記録保存）。");
      showToast("センターから加害者へ離脱要請の電話を記録しました");
    }

    // シナリオ③：通信途絶と復帰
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
        showToast("近づかない日の記録（接近 0 回）が完了しました");
      }
      return;
    }

    sim.rafId = requestAnimationFrame(tickScenario);
  }

  // =========================================================================
  // 地図ピン ドラッグ操作（自由デモ用）
  // =========================================================================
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
  // 記録・証明ビュー（直近14日間の架空データ）
  // =========================================================================
  function buildInitialRecords() {
    const list = [];
    const baseDate = new Date();
    for (let i = 0; i < 14; i++) {
      const d = new Date(baseDate);
      d.setDate(baseDate.getDate() - i);
      const label = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;

      // 3日前だけ1回接近（電話対応で離脱）、それ以外はすべて「接近 0 回（命令遵守）」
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
            { time: "18:17:40", type: "safe", message: "安全圏へ離脱を確認。被害者画面は「今は近くにいません」に復帰。" },
            { time: "18:15:10", type: "action", message: "センターから加害者へ電話し離脱を要請。離脱開始を確認。" },
            { time: "18:14:22", type: "danger", message: "接近距離（100m）に進入（最小距離 78m）。被害者スマホへ通知。" },
            { time: "18:12:05", type: "warn", message: "予告距離（300m）に進入。センターで監視強化。" },
          ]
        : [
            { time: "23:59:00", type: "safe", message: "終日、接近回数 0 回（禁止命令を遵守）。記録を別環境へ二重保管。" },
            { time: "08:00:00", type: "action", message: "端末稼働・GPS受信正常を確認。" },
          ];

      list.push({
        date: i === 0 ? `${label}（本日・デモ連動）` : label,
        alertCount,
        minDist: isIncidentDay ? 78 : 340 + (i * 17) % 180,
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
            <strong style="font-size:0.86rem; color:var(--navy);">${r.date}</strong>
            <div style="font-size:0.75rem; color:var(--text-subtle);">最小距離：約 ${r.minDist} m</div>
          </div>
          <span class="day-count-badge ${r.alertCount === 0 ? "zero" : "nonzero"}">
            ${r.alertCount === 0 ? "接近 0 回" : `接近 ${r.alertCount} 回`}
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
    badge.className = `day-count-badge ${r.alertCount === 0 ? "zero" : "nonzero"}`;
    badge.textContent = r.alertCount === 0 ? "接近 0 回（命令遵守）" : `接近 ${r.alertCount} 回（違反・対応記録あり）`;

    document.getElementById("recordDetailSummary").innerHTML =
      r.alertCount === 0
        ? `<strong>命令遵守の証明：</strong>この日は一度も禁止距離（${config.alertDist}m）に近づいていません（最小距離 約 ${r.minDist}m）。被害者の証言だけに頼らず、加害していない事実も客観的な記録で示せます。`
        : `<strong>接近記録あり：</strong>禁止距離（${config.alertDist}m）への進入が ${r.alertCount} 回記録されています。位置の跡とセンターの対応履歴は別環境へ二重保管され、警察・裁判所への証拠として利用できます。`;

    // 軌跡マップ描画
    const svg = document.getElementById("recordMapSvg");
    const v = { x: 400, y: 270 };
    const warnR = config.warnDist / METERS_PER_PX;
    const alertR = config.alertDist / METERS_PER_PX;
    const pts = r.trail.map((p) => `${p.x},${p.y}`).join(" ");

    svg.innerHTML = `
      ${buildFictionalMapBaseMarkup(800, 420)}
      <circle cx="${v.x}" cy="${v.y}" r="${warnR}" fill="rgba(245,158,11,0.07)" stroke="#f59e0b" stroke-width="2" stroke-dasharray="7 5" />
      <circle cx="${v.x}" cy="${v.y}" r="${alertR}" fill="rgba(220,38,38,0.10)" stroke="#dc2626" stroke-width="2" />
      <polyline points="${pts}" fill="none" stroke="${r.alertCount === 0 ? "#1d6f42" : "#dc2626"}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      ${r.trail
        .map(
          (p, i) =>
            `<circle cx="${p.x}" cy="${p.y}" r="${i === 0 || i === r.trail.length - 1 ? 6 : 4}" fill="${r.alertCount === 0 ? "#1d6f42" : "#dc2626"}" stroke="#fff" stroke-width="2" />`
        )
        .join("")}
      <circle cx="${v.x}" cy="${v.y}" r="9" fill="#1f536e" stroke="#fff" stroke-width="2.5" />
      <rect x="${v.x - 36}" y="${v.y + 13}" width="72" height="16" rx="3" fill="rgba(255,255,255,0.9)" />
      <text x="${v.x}" y="${v.y + 25}" text-anchor="middle" font-size="10.5" font-weight="800" fill="#163d52">被害者エリア</text>
    `;

    const labels = { safe: "遵守/解除", warn: "黄警報", danger: "赤警報", lost: "灰警報", action: "対応" };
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
  // 実地GPSモード（場面2：スマホ2台＋PC連携 & 同一ブラウザ別タブ連携）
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

    document.getElementById("btnStartLive").disabled = true;
    document.getElementById("btnStopLive").disabled = false;
    document.getElementById("liveModeBadge").textContent =
      live.serverAvailable ? `サーバー連携中 (${live.room})` : `ローカル別タブ連携 (${live.room})`;
    document.getElementById("liveConnectionInfo").textContent = live.serverAvailable
      ? `接続状態：オンライン（ルーム ${live.room} でリアルタイム連携中）`
      : "接続状態：ローカル待機中（同一ブラウザの別タブ間で同期可能）";

    // BroadcastChannel（サーバーなしでも別タブ間で検証可能）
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

    // 役割に応じたGPS取得開始
    if (live.role === "victim" || live.role === "offender") {
      if (!navigator.geolocation) {
        showToast("このブラウザは GPS (Geolocation API) に対応していません");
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
            renderLiveViewport(`GPS取得エラー (${err.message})。HTTPS接続または位置情報の許可を確認してください。`);
          },
          { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
        );
      }
    }

    // サーバーポーリング（1秒間隔）
    clearInterval(live.pollTimer);
    live.pollTimer = setInterval(pollLiveState, 1000);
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
    document.getElementById("btnStartLive").disabled = false;
    document.getElementById("btnStopLive").disabled = true;
    document.getElementById("liveModeBadge").textContent = "停止中";
  }

  async function sendLiveLocation(payload) {
    live.localRoomState[live.role] = payload;
    if (live.channel) {
      live.channel.postMessage({ type: "location", role: live.role, payload });
    }
    if (live.serverAvailable) {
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
          // 加害者ロールにはサーバー側でも status:"sending" しか返らない
          if (live.role !== "offender") {
            applyServerLiveState(data);
          }
        }
      } catch (_) {
        // 通信一時断でもクラッシュさせない
      }
    }
    renderLiveViewport();
  }

  async function pollLiveState() {
    if (!live.active || !live.serverAvailable) return;
    // 加害者は接近状態を取得しない（守るルール徹底）
    if (live.role === "offender") return;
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
      // ネットワーク揺らぎでも止めない
    }
  }

  function applyServerLiveState(data) {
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
    showToast("実地テストの位置データをすべて消去しました");
  }

  function renderLiveViewport(errorMsg = "") {
    const vp = document.getElementById("liveRoleViewport");
    const title = document.getElementById("livePanelTitle");

    if (live.role === "offender") {
      // 加害者画面：絶対に被害者位置・距離・警報を表示しない！
      title.textContent = "加害者端末（GPS送信専用）";
      const me = live.localRoomState.offender;
      vp.innerHTML = `
        <div class="phone-stage">
          <div class="phone-frame offender-frame">
            <div class="phone-statusbar"><span>${nowTimeStr().slice(0, 5)}</span><span>4G 84%</span></div>
            <div class="phone-appbar">GPS監視端末</div>
            <div class="phone-inner">
              <div class="phone-status-body">
                <div class="offender-status-tag ${live.active ? "" : "stopped"}">
                  <span class="dot-live"></span>
                  <span>${live.active ? "位置を送っています" : "送信待機中"}</span>
                </div>
                <div class="offender-meta" style="margin-top:12px;">
                  <div class="offender-meta-row"><span>ルーム</span><strong>${live.room}</strong></div>
                  <div class="offender-meta-row"><span>最終送信</span><strong>${me ? nowTimeStr() : "--:--:--"}</strong></div>
                  <div class="offender-meta-row"><span>GPS精度</span><strong>${me ? "±" + me.accuracy + " m" : "取得待ち"}</strong></div>
                </div>
                ${
                  !live.active
                    ? `<button class="btn-play" style="width:100%; margin-top:10px;" type="button" onclick="document.getElementById('btnStartLive').click()">▶ GPS送信を開始</button>`
                    : ""
                }
                ${errorMsg ? `<p style="color:var(--danger); font-size:0.78rem;">${errorMsg}</p>` : ""}
              </div>
            </div>
          </div>
          <details class="spec-disclosure">
            <summary>仕様メモ（加害者側の非通知）</summary>
            <p>加害者端末には被害者の位置・距離・接近通知は一切表示されません（サーバーからも返却しません）。</p>
          </details>
        </div>
      `;
      return;
    }

    // 距離・状態の算出（被害者・センター共通）
    const v = live.localRoomState.victim;
    const o = live.localRoomState.offender;
    const now = Date.now();
    const offenderLost = o && now - o.ts > config.lostSec * 1000;
    const dist = v && o ? haversineMeters(v.lat, v.lng, o.lat, o.lng) : null;
    const state =
      dist !== null
        ? evaluateAlertState(dist, live.localRoomState.alertState, offenderLost)
        : offenderLost
        ? "lost"
        : "safe";
    live.localRoomState.alertState = state;

    if (live.role === "victim") {
      title.textContent = "被害者スマホ（実地GPS受信）";
      const cls = state === "alert" ? "state-alert" : state === "lost" ? "state-lost" : "state-safe";
      const icon = state === "alert" ? "!" : state === "lost" ? "?" : "✓";
      const main =
        state === "alert"
          ? "近づいています"
          : state === "lost"
          ? "加害者の位置が確認できません"
          : "今は近くにいません";
      const sub =
        state === "alert"
          ? `接近距離（${config.alertDist}m）内を検知しました`
          : state === "lost"
          ? "外れ・電池切れの可能性があります"
          : "外れ・停止時も通知";

      vp.innerHTML = `
        <div class="phone-stage">
          <div class="phone-frame ${cls}">
            <div class="phone-statusbar"><span>${nowTimeStr().slice(0, 5)}</span><span>4G 92%</span></div>
            <div class="phone-appbar">接近通知アプリ</div>
            <div class="phone-inner">
              <div class="phone-status-body">
                <div class="status-icon">${icon}</div>
                <p class="victim-main-msg">${main}</p>
                <div class="victim-divider"></div>
                <p class="victim-sub-msg">${sub}</p>
                ${
                  state === "alert" || state === "lost"
                    ? `<button class="btn-center-call" type="button" onclick="alert('デモ仕様：監視センターへ通報記録を送信しました（実発信なし）')">センター直結</button>`
                    : ""
                }
                <p style="font-size:0.74rem; color:var(--text-subtle); margin-top:10px;">
                  被害者GPS：${v ? "取得済 (±" + v.accuracy + "m)" : "待機中"} /
                  加害者GPS：${o ? "接続済" : "待機中"}
                </p>
                ${
                  !live.active
                    ? `<button class="btn-play" style="width:100%; margin-top:8px;" type="button" onclick="document.getElementById('btnStartLive').click()">▶ 実地GPSを開始</button>`
                    : ""
                }
                ${errorMsg ? `<p style="color:var(--danger); font-size:0.76rem;">${errorMsg}</p>` : ""}
              </div>
            </div>
          </div>
        </div>
      `;
      return;
    }

    // 監視センター（PC）
    title.textContent = "監視センター（実地GPSリアルタイム監視）";
    const levelClass =
      state === "alert" ? "level-danger" : state === "warn" ? "level-warn" : state === "lost" ? "level-lost" : "";
    const badgeText =
      state === "alert"
        ? "警報（赤）：接近距離内"
        : state === "warn"
        ? "警報（黄）：予告距離内"
        : state === "lost"
        ? "警報（灰）：通信途絶"
        : "平常監視中";

    vp.innerHTML = `
      <div class="distance-card" style="margin-bottom:12px;">
        <div class="distance-top">
          <div>
            <span style="font-size:0.8rem; color:var(--text-muted); font-weight:700;">実測GPS距離（Haversine）：</span>
            <span class="distance-value ${state === "alert" ? "is-danger" : state === "warn" ? "is-warn" : ""}">
              ${dist !== null ? dist + " m" : "2台のGPS待機中"}
            </span>
          </div>
          <span class="distance-thresholds">予告 ${config.warnDist}m / 接近 ${config.alertDist}m</span>
        </div>
      </div>

      <div class="alert-box ${levelClass}" style="margin-bottom:12px;">
        <div class="alert-header-row">
          <span class="alert-badge">${badgeText}</span>
          <span style="font-size:0.78rem; color:var(--text-muted);">
            被害者：${v ? "接続中 (±" + v.accuracy + "m)" : "未接続"} ／ 加害者：${o ? "接続中 (±" + o.accuracy + "m)" : "未接続"}
          </span>
        </div>
        <div class="center-actions">
          <button class="btn-action btn-call-police" type="button" onclick="window.__liveAction('police')">警察へ連絡</button>
          <span class="btn-action-note">※ デモでは記録のみ保存（実発信なし）</span>
        </div>
      </div>

      <div class="log-panel">
        <div class="log-panel-head"><span>実地テスト 対応ログ（メモリのみ・消去可）</span></div>
        <ul class="log-list">
          ${
            (live.localRoomState.logs || []).length
              ? live.localRoomState.logs
                  .map(
                    (l) => `<li class="log-item"><span class="log-time">${l.time}</span><span class="log-tag action">記録</span><span>${l.message}</span></li>`
                  )
                  .join("")
              : `<li class="log-item" style="color:var(--text-subtle);">まだイベントはありません</li>`
          }
        </ul>
      </div>
    `;
  }

  window.__liveAction = async function (kind) {
    const msg =
      kind === "offender"
        ? "【センター対応】加害者へ離脱要請の電話を記録（デモ・実発信なし）"
        : "【センター対応】警察へ連絡を記録（デモ・実発信なし）";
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
    // 上部タブ切替
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.view;
        document.querySelectorAll(".nav-tab").forEach((t) => {
          const active = t.dataset.view === target;
          t.classList.toggle("active", active);
          t.setAttribute("aria-selected", active ? "true" : "false");
        });
        document.querySelectorAll(".view-section").forEach((sec) => {
          sec.classList.toggle("active", sec.id === `view-${target}`);
        });
        if (target === "records") renderRecordsSummary();
      });
    });

    document.getElementById("btnGoRecordsFromCenter").addEventListener("click", () => {
      document.querySelector('.nav-tab[data-view="records"]').click();
    });

    // シナリオ選択・再生操作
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

    // 被害者スマホの操作
    document.getElementById("chkVictimShowMap").addEventListener("change", (e) => {
      sim.victimShowMap = e.target.checked;
      updatePresentationUI(false);
    });
    document.getElementById("btnVictimCallCenter").addEventListener("click", () => {
      sim.victimCalledCenter = true;
      addSimLog("action", "【被害者操作】「センター直結」ボタンが押されました（デモ・実発信なし）。");
      showToast("監視センターへ直結通報を記録しました");
      updatePresentationUI(false);
    });

    // 監視センターの対応ボタン
    document.getElementById("btnCenterCallPolice").addEventListener("click", () => {
      addSimLog("action", "【センター対応】状況を確認し、警察へ連絡しました（デモ・実発信なし）。");
      showToast("警察への連絡を記録しました");
    });

    // 加害者端末：通信途絶シミュレーションスイッチ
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

    // 実地GPSモード操作
    document.querySelectorAll(".role-choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".role-choice-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        live.role = btn.dataset.liveRole;
        if (live.active) {
          stopLiveMode();
          startLiveMode();
        } else {
          renderLiveViewport();
        }
      });
    });
    document.getElementById("btnStartLive").addEventListener("click", startLiveMode);
    document.getElementById("btnStopLive").addEventListener("click", stopLiveMode);
    document.getElementById("btnClearLiveData").addEventListener("click", clearLiveData);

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

    document.getElementById("btnOpenSettings").addEventListener("click", () => {
      rWarn.value = String(config.warnDist);
      rAlert.value = String(config.alertDist);
      rBuf.value = String(config.releaseBuf);
      rLost.value = String(config.lostSec);
      cSound.checked = config.soundEnabled;
      syncModalLabels();
      modal.classList.add("open");
    });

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
      if (live.serverAvailable) {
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

    // URLパラメータで直接役割を開く（スマホ2台テスト用: ?mode=live&role=victim&room=DEMO-01）
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "live") {
      const role = params.get("role");
      const room = params.get("room");
      if (room) document.getElementById("inputRoomId").value = room;
      if (role && ["victim", "offender", "center"].includes(role)) {
        live.role = role;
        document.querySelectorAll(".role-choice-btn").forEach((b) => {
          b.classList.toggle("active", b.dataset.liveRole === role);
        });
      }
      document.querySelector('.nav-tab[data-view="live"]').click();
    }

    initMapDragging();
    loadScenario("approach", false);
    renderRecordsSummary();
    renderLiveViewport();

    // スマホプレビューのステータスバー時計を更新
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
