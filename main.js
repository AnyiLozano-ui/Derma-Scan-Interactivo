import {
  FaceLandmarker,
  HandLandmarker,
  FilesetResolver
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";

/* ===================== ELEMENTOS ===================== */
const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

const statusEl = document.getElementById("status");
const hudLine = document.getElementById("hudLine");
const scoreLine = document.getElementById("scoreLine");
const questionLine = document.getElementById("questionLine");
const feedbackLine = document.getElementById("feedbackLine");
const productTitle = document.getElementById("productTitle");
const productReason = document.getElementById("productReason");
const toast = document.getElementById("toast");

let faceLandmarker = null;
let handLandmarker = null;
let lastVideoTime = -1;

/* ===================== CONFIG ===================== */
const TOUCH_HOLD_MS = 320;
const COOLDOWN_MS = 650;
// Selección más cómoda para eventos:
// ya no hay que tocar el círculo/imagen exacta, basta con tocar la zona real del rostro.
const THRESH_FACTOR_ENTER = 0.32;
const THRESH_FACTOR_EXIT = 0.42;
const SWITCH_IMPROVE_RATIO = 0.72;
const TARGET_SMOOTH = 0.78;

let cooldownUntil = 0;
let lockedRegion = null;
let holdStart = null;
let faceTargets = null;
let exploredZones = new Set();
let currentInfoRegion = null;
let infoBubbleTimer = null;
const INFO_VISIBLE_MS = 3600;
let noFaceFrames = 0;
let fallbackMode = false;

let smoothTargets = {
  forehead: null,
  leftCheek: null,
  nose: null,
  rightCheek: null,
  chin: null
};

/* ===================== CONTENIDO DERMATOLÓGICO ===================== */
const DERMA_ZONES = {
  forehead: {
    card: 0,
    code: "F",
    label: "Frente",
    lesion: "Acné / brotes",
    short: "Granitos o poros obstruidos frecuentes en zonas con grasa y sudor.",
    info:
      "El acné puede aparecer por exceso de grasa, poros obstruidos, sudor, maquillaje o cambios hormonales. Recomendación educativa: limpieza suave, no manipular las lesiones y consultar dermatología si es persistente o doloroso."
  },
  leftCheek: {
    card: 1,
    code: "MI",
    label: "Mejilla izquierda",
    lesion: "Mancha / hiperpigmentación",
    short: "Zonas oscuras que pueden relacionarse con sol o irritación previa.",
    info:
      "Las manchas pueden intensificarse con exposición solar, inflamación previa o cambios hormonales. Recomendación educativa: protector solar diario, evitar automedicarse y consultar si cambia rápido, crece o tiene bordes irregulares."
  },
  nose: {
    card: 2,
    code: "N",
    label: "Nariz",
    lesion: "Rosácea / enrojecimiento",
    short: "Enrojecimiento visible, sensibilidad o sensación de calor en la zona central.",
    info:
      "El enrojecimiento puede estar asociado a piel sensible, rosácea, calor, alcohol, picante o cambios de temperatura. Recomendación educativa: rutina suave, evitar irritantes y consultar para orientación personalizada."
  },
  rightCheek: {
    card: 3,
    code: "MD",
    label: "Mejilla derecha",
    lesion: "Resequedad / irritación",
    short: "Textura seca, tirantez o descamación leve por barrera cutánea alterada.",
    info:
      "La resequedad puede aparecer por jabones fuertes, clima, exceso de exfoliación o falta de hidratación. Recomendación educativa: limpiador suave, hidratación y protección solar. Si hay ardor o empeora, consultar dermatología."
  },
  chin: {
    card: 0,
    code: "B",
    label: "Barbilla",
    lesion: "Dermatitis / irritación perioral",
    short: "Irritación alrededor de boca o barbilla por roce, productos o sensibilidad.",
    info:
      "La irritación en barbilla puede relacionarse con roce, mascarillas, saliva, cosméticos o productos muy fuertes. Recomendación educativa: suspender irritantes, usar productos suaves y consultar si persiste."
  }
};

const ORDERED_REGIONS = ["forehead", "leftCheek", "nose", "rightCheek", "chin"];

/* ===================== IMÁGENES DE FILTROS AR ===================== */
const FILTER_ASSETS = {
  forehead: "assets/acne_severo.png",
  leftCheek: "assets/manchas.png",
  nose: "assets/rosacea.png",
  rightCheek: "assets/quemadura_solar.png",
  chin: "assets/irritacion.png"
};

const FILTER_IMAGES = {};

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function loadFilterImages() {
  const entries = await Promise.all(
    Object.entries(FILTER_ASSETS).map(async ([region, src]) => [region, await loadImage(src)])
  );
  entries.forEach(([region, img]) => {
    if (img) FILTER_IMAGES[region] = img;
  });
}

function drawFilterImage(img, x, y, w, h, alpha = 0.72, rotation = 0, blend = "source-over") {
  if (!img) return false;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = blend;
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.restore();
  return true;
}


/* ===================== AUDIO ===================== */
let audioCtx = null;
function beep(freq, durationMs, type = "sine", gain = 0.05) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    g.gain.value = gain;
    osc.connect(g);
    g.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + durationMs / 1000);
  } catch {}
}
function soundOpen() {
  beep(660, 80, "triangle", 0.045);
  setTimeout(() => beep(920, 100, "sine", 0.045), 90);
}

/* ===================== UI ===================== */
function showToast(msg) {
  if (!toast) return;
  toast.textContent = msg;
  toast.style.opacity = "1";
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => (toast.style.opacity = "0"), 1800);
}

function updateScoreUI() {
  if (scoreLine) {
    scoreLine.textContent = `🧴 Zonas exploradas: ${exploredZones.size} | ✨ Modo educativo`;
  }
}

function resetOptionStyles() {
  for (let i = 0; i < 4; i++) {
    const card = document.getElementById(`opt${i}`);
    if (!card) continue;
    card.style.borderColor = "rgba(255,255,255,0.08)";
    card.style.boxShadow = "0 8px 24px rgba(0,0,0,0.15)";
    card.style.transform = "none";
    card.style.background = "rgba(255,255,255,0.05)";
  }
}

function styleOption(index, kind) {
  const card = document.getElementById(`opt${index}`);
  if (!card) return;
  if (kind === "selected") {
    card.style.borderColor = "#06b6d4";
    card.style.boxShadow = "0 14px 34px rgba(6,182,212,0.22)";
    card.style.transform = "translateY(-2px) scale(1.01)";
    card.style.background = "rgba(6,182,212,0.10)";
  }
  if (kind === "active") {
    card.style.borderColor = "#22c55e";
    card.style.boxShadow = "0 14px 34px rgba(34,197,94,0.22)";
    card.style.transform = "translateY(-2px) scale(1.01)";
    card.style.background = "rgba(34,197,94,0.10)";
  }
}

function renderDermaCards() {
  const visible = ["forehead", "leftCheek", "nose", "rightCheek"];
  visible.forEach((region, i) => {
    const item = DERMA_ZONES[region];
    const t = document.getElementById(`optT${i}`);
    const d = document.getElementById(`optD${i}`);
    if (t) t.textContent = `${item.label}: ${item.lesion}`;
    if (d) d.textContent = item.short;
  });
  if (questionLine) questionLine.textContent = "Señala frente, mejillas, nariz o barbilla";
  resetOptionStyles();
}

function showDermaInfo(region) {
  const item = DERMA_ZONES[region];
  if (!item) return;

  currentInfoRegion = region;
  exploredZones.add(region);
  updateScoreUI();
  resetOptionStyles();
  styleOption(item.card, "active");

  // Mensaje corto: aparece sobre la cámara y se quita solo.
  if (feedbackLine) {
    feedbackLine.textContent = `✅ ${item.label}: ${item.lesion}`;
  }
  if (productTitle) productTitle.textContent = item.lesion;
  if (productReason) productReason.textContent = item.short;
  if (statusEl) statusEl.textContent = `Filtro activo: ${item.label}`;
  if (hudLine) hudLine.textContent = `✨ ${item.lesion}`;

  clearTimeout(infoBubbleTimer);
  infoBubbleTimer = setTimeout(() => {
    if (currentInfoRegion === region) {
      currentInfoRegion = null;
      resetOptionStyles();
      if (statusEl) statusEl.textContent = "Listo para señalar otra zona 👆";
      if (hudLine) hudLine.textContent = "🧠 IA: señala otra zona del rostro.";
      if (feedbackLine) feedbackLine.textContent = "👆 Levanta el dedo índice y señala una zona marcada en el rostro.";
      drawOverlay(null);
    }
  }, INFO_VISIBLE_MS);

  soundOpen();
  showToast(`✨ ${item.label}`);
  cooldownUntil = performance.now() + COOLDOWN_MS;
}

/* ===================== GEOMETRÍA ===================== */
function avgPoints(points) {
  const valid = points.filter(Boolean);
  if (!valid.length) return { x: 0.5, y: 0.5, z: 0 };
  const sum = valid.reduce((acc, p) => {
    acc.x += p.x;
    acc.y += p.y;
    return acc;
  }, { x: 0, y: 0 });
  return { x: sum.x / valid.length, y: sum.y / valid.length, z: 0 };
}

function lerpPoint(prev, next, alpha = 0.78) {
  if (!prev) return next;
  return {
    x: prev.x * alpha + next.x * (1 - alpha),
    y: prev.y * alpha + next.y * (1 - alpha),
    z: 0
  };
}

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointBetween(a, b, ax = 0.5, ay = 0.5) {
  return { x: a.x * (1 - ax) + b.x * ax, y: a.y * (1 - ay) + b.y * ay, z: 0 };
}

function getFaceTargets(faceLm) {
  const leftSide = faceLm[234];
  const rightSide = faceLm[454];
  const nose = faceLm[1];
  const chin = faceLm[152];
  const top = faceLm[10];
  // Algunos dispositivos/navegadores no retornan puntos de iris (468+). Usamos ojos estándar como respaldo.
  const leftEye = avgPoints([faceLm[468], faceLm[469], faceLm[470], faceLm[471], faceLm[472], faceLm[33], faceLm[133], faceLm[159], faceLm[145]]);
  const rightEye = avgPoints([faceLm[473], faceLm[474], faceLm[475], faceLm[476], faceLm[477], faceLm[362], faceLm[263], faceLm[386], faceLm[374]]);
  const mouth = avgPoints([faceLm[13], faceLm[14], faceLm[78], faceLm[308]]);

  // Puntos donde se dibujan los filtros dermatológicos.
  const foreheadRaw = avgPoints([top, faceLm[9], faceLm[151]]);
  // Distribución anatómica más limpia: cada filtro queda en su propia zona
  // y se separa del centro para que no se monten unos sobre otros.
  foreheadRaw.y += 0.015;

  const leftCheekRaw = pointBetween(leftSide, nose, 0.30, 0.5);
  leftCheekRaw.y = (leftEye.y * 0.45 + mouth.y * 0.55);
  leftCheekRaw.x -= 0.018;

  const rightCheekRaw = pointBetween(rightSide, nose, 0.30, 0.5);
  rightCheekRaw.y = (rightEye.y * 0.45 + mouth.y * 0.55);
  rightCheekRaw.x += 0.018;

  const noseRaw = avgPoints([faceLm[1], faceLm[4]]);
  noseRaw.y -= 0.006;

  const chinRaw = avgPoints([chin, mouth]);
  chinRaw.y += 0.030;

  // Puntos invisibles donde el usuario puede seleccionar.
  // Esto permite tocar ojos, nariz o boca sin tener que chocar con la imagen del filtro.
  const hitTargetsRaw = {
    forehead: foreheadRaw,
    leftCheek: leftEye,
    nose: noseRaw,
    rightCheek: rightEye,
    chin: mouth
  };

  smoothTargets.forehead = lerpPoint(smoothTargets.forehead, foreheadRaw, TARGET_SMOOTH);
  smoothTargets.leftCheek = lerpPoint(smoothTargets.leftCheek, leftCheekRaw, TARGET_SMOOTH);
  smoothTargets.nose = lerpPoint(smoothTargets.nose, noseRaw, TARGET_SMOOTH);
  smoothTargets.rightCheek = lerpPoint(smoothTargets.rightCheek, rightCheekRaw, TARGET_SMOOTH);
  smoothTargets.chin = lerpPoint(smoothTargets.chin, chinRaw, TARGET_SMOOTH);

  const faceW = Math.max(0.0001, Math.abs(rightSide.x - leftSide.x));
  return {
    forehead: smoothTargets.forehead,
    leftCheek: smoothTargets.leftCheek,
    nose: smoothTargets.nose,
    rightCheek: smoothTargets.rightCheek,
    chin: smoothTargets.chin,
    hit: hitTargetsRaw,
    enterThresh: faceW * THRESH_FACTOR_ENTER,
    exitThresh: faceW * THRESH_FACTOR_EXIT,
    faceW
  };
}


function getFallbackFaceTargets() {
  const centerX = 0.5;
  const centerY = 0.47;
  const faceW = 0.38;
  return {
    forehead: { x: centerX, y: centerY - 0.18, z: 0 },
    leftCheek: { x: centerX - 0.12, y: centerY + 0.02, z: 0 },
    nose: { x: centerX, y: centerY + 0.02, z: 0 },
    rightCheek: { x: centerX + 0.12, y: centerY + 0.02, z: 0 },
    chin: { x: centerX, y: centerY + 0.21, z: 0 },
    hit: {
      forehead: { x: centerX, y: centerY - 0.18, z: 0 },
      leftCheek: { x: centerX - 0.09, y: centerY - 0.03, z: 0 },
      nose: { x: centerX, y: centerY + 0.02, z: 0 },
      rightCheek: { x: centerX + 0.09, y: centerY - 0.03, z: 0 },
      chin: { x: centerX, y: centerY + 0.12, z: 0 }
    },
    enterThresh: faceW * THRESH_FACTOR_ENTER,
    exitThresh: faceW * THRESH_FACTOR_EXIT,
    faceW
  };
}

function drawFaceInfoBubble(region) {
  if (!region || !faceTargets?.[region]) return;
  const item = DERMA_ZONES[region];
  const pt = faceTargets[region];
  const x = pt.x * canvas.width;
  const y = pt.y * canvas.height;
  const bubbleW = Math.min(430, canvas.width * 0.54);
  const bubbleH = 148;
  const preferRight = pt.x < 0.58;
  let bx = preferRight ? x + 66 : x - bubbleW - 66;
  let by = y - bubbleH / 2;
  bx = Math.max(12, Math.min(canvas.width - bubbleW - 12, bx));
  by = Math.max(12, Math.min(canvas.height - bubbleH - 12, by));

  ctx.save();
  ctx.strokeStyle = 'rgba(34,197,94,0.95)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(preferRight ? bx : bx + bubbleW, by + bubbleH / 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(8,15,28,0.88)';
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1;
  roundRect(ctx, bx, by, bubbleW, bubbleH, 18);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 22px Inter, sans-serif';
  ctx.fillText(item.lesion, bx + 20, by + 18);
  ctx.font = '16px Inter, sans-serif';
  wrapText(item.short, bx + 20, by + 58, bubbleW - 40, 22, 3);
  ctx.font = 'bold 15px Inter, sans-serif';
  ctx.fillStyle = '#67e8f9';
  ctx.fillText(item.label, bx + 20, by + bubbleH - 32);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(text, x, y, maxWidth, lineHeight, maxLines = 4) {
  const words = text.split(' ');
  let line = '';
  let lines = 0;
  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    if (ctx.measureText(testLine).width > maxWidth && n > 0) {
      ctx.fillText(line.trim(), x, y);
      line = words[n] + ' ';
      y += lineHeight;
      lines++;
      if (lines >= maxLines - 1) break;
    } else {
      line = testLine;
    }
  }
  if (line && lines < maxLines) ctx.fillText(line.trim(), x, y);
}

/* ===================== OVERLAY ===================== */
function drawTarget(pt, region, active = false) {
  // Los círculos de selección se quitaron a propósito.
  // La selección ahora es invisible y se hace tocando zonas naturales del rostro:
  // ojos, nariz, boca/barbilla o frente.
}


function drawLesionFilter(pt, region) {
  if (!pt) return;

  const img = FILTER_IMAGES[region];
  const x = pt.x * canvas.width;
  const y = pt.y * canvas.height;
  const active = currentInfoRegion === region;
  const faceWpx = Math.max(110, (faceTargets?.faceW || 0.34) * canvas.width);
  const scale = active ? 1.25 : 1.12;

  // Estas imágenes PNG transparentes son los filtros visuales que se pegan al rostro.
  // Se ven como acné, quemadura solar, manchas, rosácea o irritación según la zona.
  const sizes = {
    // Tamaños más pequeños y offsets separados para que no se peguen.
    // Opacidad suave para que se mezclen mejor con la piel.
    forehead: { w: faceWpx * 0.50, h: faceWpx * 0.31, dx: 0, dy: -faceWpx * 0.075, a: active ? 0.82 : 0.56 },
    leftCheek: { w: faceWpx * 0.36, h: faceWpx * 0.30, dx: -faceWpx * 0.095, dy: faceWpx * 0.012, a: active ? 0.78 : 0.52 },
    nose: { w: faceWpx * 0.27, h: faceWpx * 0.29, dx: 0, dy: -faceWpx * 0.010, a: active ? 0.74 : 0.48 },
    rightCheek: { w: faceWpx * 0.38, h: faceWpx * 0.30, dx: faceWpx * 0.100, dy: faceWpx * 0.012, a: active ? 0.78 : 0.52 },
    chin: { w: faceWpx * 0.34, h: faceWpx * 0.27, dx: 0, dy: faceWpx * 0.085, a: active ? 0.78 : 0.50 }
  };

  const s = sizes[region];
  if (img && s) {
    drawFilterImage(
      img,
      x + s.dx,
      y + s.dy,
      s.w * scale,
      s.h * scale,
      s.a,
      region === "leftCheek" ? -0.08 : region === "rightCheek" ? 0.08 : 0,
      region === "nose" || region === "chin" ? "screen" : "source-over"
    );
    return;
  }

  // Respaldo por si alguna imagen no carga.
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, active ? 30 : 24, 0, Math.PI * 2);
  ctx.fillStyle = active ? "rgba(244,63,94,0.42)" : "rgba(244,63,94,0.25)";
  ctx.fill();
  ctx.restore();
}


function drawOverlay(indexTip) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!faceTargets) return;

  ORDERED_REGIONS.forEach((region) => drawLesionFilter(faceTargets[region], region));
  // No dibujamos puntos/círculos encima de las imágenes. Solo queda el filtro visual y el aviso temporal.
  drawFaceInfoBubble(currentInfoRegion);

  if (indexTip) {
    const x = indexTip.x * canvas.width;
    const y = indexTip.y * canvas.height;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    ctx.fill();
    ctx.strokeStyle = "rgba(34,197,94,0.95)";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
}

/* ===================== MODELOS ===================== */
async function setupCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user",
      width: { ideal: 1280 },
      height: { ideal: 720 }
    },
    audio: false
  });
  video.srcObject = stream;
  await new Promise((resolve) => (video.onloadedmetadata = resolve));
  await video.play();
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
}

async function loadModels() {
  const resolver = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
  );

  faceLandmarker = await FaceLandmarker.createFromOptions(resolver, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
    },
    runningMode: "VIDEO",
    numFaces: 1,
    minFaceDetectionConfidence: 0.25,
    minFacePresenceConfidence: 0.25,
    minTrackingConfidence: 0.25,
    outputFaceBlendshapes: false
  });

  handLandmarker = await HandLandmarker.createFromOptions(resolver, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
    },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.25,
    minHandPresenceConfidence: 0.25,
    minTrackingConfidence: 0.25
  });

  if (statusEl) statusEl.textContent = "✅ Modelos cargados";
}

/* ===================== LOOP ===================== */
function loop() {
  requestAnimationFrame(loop);
  if (!faceLandmarker || !handLandmarker) return;
  if (video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;

  const t = performance.now();
  const faceRes = faceLandmarker.detectForVideo(video, t);
  const handRes = handLandmarker.detectForVideo(video, t);

  const faceLm = faceRes.faceLandmarks?.[0];
  const handLm = handRes.landmarks?.[0];
  const indexTip = handLm?.[8];
  const inCooldown = t < cooldownUntil;

  if (!faceLm) {
    noFaceFrames++;
    fallbackMode = noFaceFrames > 45;
    faceTargets = fallbackMode ? getFallbackFaceTargets() : null;
    drawOverlay(indexTip);
    if (statusEl) statusEl.textContent = fallbackMode
      ? "Modo ayuda activo: ubica tu cara en el centro"
      : "Buscando rostro... mira de frente a la cámara";
    if (hudLine) hudLine.textContent = fallbackMode
      ? "🧠 IA: no detecta bien el rostro, pero puedes probar las zonas guía."
      : "🧠 IA: necesito buena luz y la cara completa dentro del recuadro.";
    lockedRegion = null;
    holdStart = null;
    return;
  }

  noFaceFrames = 0;
  fallbackMode = false;
  faceTargets = getFaceTargets(faceLm);
  drawOverlay(indexTip);

  if (!indexTip) {
    if (statusEl) statusEl.textContent = "Muestra tu dedo índice ✋";
    if (hudLine) hudLine.textContent = "🧠 IA: señala un punto del mapa dermatológico.";
    lockedRegion = null;
    holdStart = null;
    return;
  }

  if (inCooldown) {
    if (statusEl) statusEl.textContent = "⏳ Filtro mostrado por unos segundos...";
    return;
  }

  const distances = Object.fromEntries(
    ORDERED_REGIONS.map((region) => [region, dist2D(indexTip, faceTargets.hit?.[region] || faceTargets[region])])
  );
  const bestNow = Object.entries(distances)
    .map(([region, distance]) => ({ region, distance }))
    .sort((a, b) => a.distance - b.distance)[0];

  if (!lockedRegion) {
    if (bestNow.distance < faceTargets.enterThresh) {
      lockedRegion = bestNow.region;
      holdStart = t;
    } else {
      if (statusEl) statusEl.textContent = "👆 Toca con el dedo una zona del rostro...";
      if (hudLine) hudLine.textContent = "🧠 IA: puedes tocar ojos, nariz, boca/barbilla o frente.";
      return;
    }
  } else {
    const distLocked = distances[lockedRegion];
    if (distLocked > faceTargets.exitThresh) {
      lockedRegion = null;
      holdStart = null;
      return;
    }
    if (bestNow.region !== lockedRegion && bestNow.distance < distLocked * SWITCH_IMPROVE_RATIO) {
      lockedRegion = bestNow.region;
      holdStart = t;
    }
  }

  const held = holdStart ? t - holdStart : 0;
  const pct = Math.min(100, Math.round((held / TOUCH_HOLD_MS) * 100));
  const item = DERMA_ZONES[lockedRegion];

  resetOptionStyles();
  styleOption(item.card, "selected");
  if (statusEl) statusEl.textContent = `Detectando ${item.label}... ${pct}%`;
  if (hudLine) hudLine.textContent = `🧠 IA: mantén el dedo un momento en la zona seleccionada`;

  if (held >= TOUCH_HOLD_MS) {
    showDermaInfo(lockedRegion);
    lockedRegion = null;
    holdStart = null;
  }
}

/* ===================== INIT ===================== */
async function init() {
  try {
    updateScoreUI();
    renderDermaCards();

    if (statusEl) statusEl.textContent = "Cargando filtros dermatológicos...";
    await loadFilterImages();

    if (statusEl) statusEl.textContent = "Activando cámara...";
    await setupCamera();

    if (statusEl) statusEl.textContent = "Cargando modelos...";
    await loadModels();

    if (hudLine) hudLine.textContent = "🧠 IA: lista. Los filtros dermatológicos aparecen como imágenes libres sobre el rostro; toca ojos, nariz, boca/barbilla o frente para activar el aviso temporal.";
    loop();
  } catch (err) {
    console.error(err);
    if (statusEl) statusEl.textContent = "Error: revisa permisos de cámara o ejecuta con servidor local.";
    if (hudLine) hudLine.textContent = "🧠 IA: no pude iniciar. Usa http://localhost y revisa F12.";
  }
}

init();
