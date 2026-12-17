"use strict";

// The phone prototype's tesseract. Pose, orbit and reaction time advance once per frame,
// not once per canvas: the progress line, conversation and empty deck share one character.
function axrFirstMate(root) {
  const duration = { greet: 2100, celebrate: 2300, confused: 2300, roll: 2300, salute: 1400, nod: 1400, tick: 1700 };
  // Angular velocities (rad/s), halo, scale, lid, eye size and jitter, in prototype order.
  const targets = {
    idle: [.05, .03, .35, 1, 0, 1, 0], listening: [0, 0, 1, 1, 0, 1.22, 0], working: [1.15, .78, 1, 1, .32, .95, 0],
    greet: [.05, .04, .8, 1.06, 0, 1.1, 0], celebrate: [.9, .6, 1, 1.1, 0, 1.1, 0],
    confused: [0, 0, .6, 1, .1, 1, 1], roll: [.09, .06, .5, 1, 0, 1, 0],
    salute: [.04, .03, .7, 1.02, 0, 1.14, 0], nod: [.04, .03, .6, 1.02, 0, 1.06, 0], tick: [.05, .04, .6, 1, 0, 1.06, 0],
  };
  const tau = Math.PI * 2;
  const clamp = (x) => Math.min(1, Math.max(0, x));
  const pulse = (t, start, span) => Math.sin(Math.PI * clamp((t - start) / span));
  const vertices = Array.from({ length: 16 }, (_, i) => [1, 2, 4, 8].map((bit) => i & bit ? 1 : -1));
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const visible = new Set();
  let busy = false, listening = false, crew = 0;
  let reaction, began, notice = -Infinity, receive = -Infinity;
  let a = .7, b = .35, heat = 0, blink = 3200;
  let pose = targets.idle.slice();
  let last = -Infinity, timer;
  let colors;

  function palette() {
    const style = getComputedStyle(document.documentElement);
    const rgb = (key) => style.getPropertyValue(key).trim().slice(1).match(/../g).map((hex) => parseInt(hex, 16));
    return { cool: rgb("--wire-accent"), hot: rgb("--wire-hot"), light: document.documentElement.dataset.theme === "light" };
  }
  function draw(canvas, now, name, t) {
    const ctx = canvas.getContext("2d");
    const size = canvas.clientWidth;
    const px = Math.round(size * Math.min(devicePixelRatio, 2));
    if (canvas.width !== px) canvas.width = px;
    if (canvas.height !== px) canvas.height = px;
    const label = `First mate: ${name}${crew ? `, ${crew} crewmate${crew === 1 ? "" : "s"} working` : ""}`;
    if (canvas.getAttribute("aria-label") !== label) canvas.setAttribute("aria-label", label);
    const { cool, hot, light } = colors;
    const color = cool.map((value, i) => Math.round(value + (hot[i] - value) * heat));
    const ink = (alpha, rgb = color) => `rgba(${rgb.join(",")},${clamp(alpha)})`;
    const dot = (x, y, radius, fill) => {
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, tau); ctx.fill();
    };
    const stroke = (width, paint) => {
      ctx.lineWidth = width; ctx.strokeStyle = paint; ctx.stroke();
    };
    const [, , glow, scale, lid, eye, jitter] = pose;
    const radius = size * .27 * scale;
    const ring = clamp(1 - (now - notice) / 900);
    const answer = clamp(1 - (now - receive) / 700);
    const nod = name === "nod" ? pulse(t, .05, .3) + .6 * pulse(t, .36, .24) : 0;
    const salute = name === "salute" ? pulse(t, .2, .36) : 0;
    const spring = clamp((t - .2) / .24) - 1;
    const roll = clamp((t - .08) / .75);
    const spin = name === "roll" ? Math.PI * (roll < .5 ? 2 * roll ** 2 : 1 - 2 * (1 - roll) ** 2)
      : name === "salute" ? -.2 * pulse(t, 0, .26) + Math.PI / 2 * (1 + 2.9 * spring ** 3 + 1.9 * spring ** 2)
      : name === "confused" ? .18 * Math.sin(t * Math.PI * 5) * Math.sin(t * Math.PI) : 0;
    ctx.setTransform(px / size, 0, 0, px / size, px / 2, px / 2);
    ctx.clearRect(-size / 2, -size / 2, size, size);
    ctx.lineCap = "round";
    const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, size / 2);
    halo.addColorStop(0, ink((glow * (.1 + heat * .16) + ring * .3 + answer * .25 + (nod + salute) * .16) * (light ? 1.4 : 1)));
    halo.addColorStop(1, ink(0));
    ctx.fillStyle = halo; ctx.fillRect(-size / 2, -size / 2, size, size);
    ctx.save();
    ctx.translate(0, size * (.045 * nod - .03 * salute));
    ctx.scale(1 + .02 * nod - .02 * salute, 1 - .04 * nod + .05 * salute);
    if (name === "greet") ctx.rotate(.07 * pulse(t, 0, .55));
    if (name === "tick") ctx.rotate(.06 * pulse(t, .08, .74));
    if (name === "confused") ctx.rotate(.08 * Math.sin(t * Math.PI * 3) * Math.sin(t * Math.PI));
    // Rotate in XW and YZ, then project twice: fourth dimension to depth, depth to screen.
    const pitch = b - .5 * nod + .16 * salute;
    const points = vertices.map(([x, y, z, w], i) => {
      const x1 = x * Math.cos(a + spin) - w * Math.sin(a + spin);
      const w1 = x * Math.sin(a + spin) + w * Math.cos(a + spin);
      const y1 = y * Math.cos(pitch) - z * Math.sin(pitch);
      const z1 = y * Math.sin(pitch) + z * Math.cos(pitch);
      const depth = 2.6 / (2.6 - w1 * .55);
      const zoom = 3.4 / (3.4 - z1 * depth * .5);
      const factor = depth * zoom * radius * .5;
      const shake = jitter * Math.sin(t * Math.PI) * .09 * radius;
      return [x1 * factor + shake * Math.sin(now / 70 + i * 3.1), y1 * factor + shake * Math.cos(now / 77 + i * 5.7), (depth + zoom) / 2];
    });
    points.forEach(([x, y, depth], index) => {
      // Each edge changes one bit. Only draw it from the end without that bit set.
      for (const bit of [1, 2, 4, 8]) {
        if (index & bit) continue;
        const [u, v, far] = points[index | bit];
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(u, v);
        stroke(Math.max(.8, size / 80), ink(.18 + ((depth + far) / 2 - .8) * .9));
      }
    });
    for (const [x, y, depth] of points) {
      const r = Math.max(.9, size / 75 * depth);
      dot(x, y, r, ink(.85));
      if (heat > .3) dot(x, y, r / 2, ink((heat - .3) * .9, [255, 244, 230]));
    }
    const happy = ["nod", "greet", "celebrate", "tick"].includes(name) && t > (name === "tick" ? .47 : .1) && t < .85;
    const closed = Math.max(lid, motion.matches ? 0 : pulse(now, blink, 160), name === "salute" && t < .38 ? .5 : 0);
    const eyes = light ? ink(1, cool) : "#f4fcff";
    for (const side of [-1, 1]) {
      const x = side * radius * .2, y = radius * ((listening ? .04 : -.04) + .055 * nod - .03 * salute + .04 * answer);
      ctx.beginPath();
      if (happy) {
        ctx.arc(x, y, radius * .1 * eye, Math.PI * 1.1, Math.PI * 1.9);
        stroke(Math.max(1, radius * .05), eyes);
      } else {
        ctx.ellipse(x, y, radius * .085 * eye, radius * .11 * eye * Math.max(.08, 1 - closed), 0, 0, tau);
        ctx.fillStyle = eyes; ctx.fill();
      }
    }
    ctx.restore();
    if (name === "tick") {
      const f = clamp((t - .17) / .26);
      ctx.beginPath(); ctx.moveTo(.58 * radius, .73 * radius);
      const down = clamp(f / .35), up = clamp((f - .35) / .65);
      ctx.lineTo((.58 + .16 * down) * radius, (.73 + .17 * down) * radius);
      if (up) ctx.lineTo((.74 + .28 * up) * radius, (.9 - .39 * up) * radius);
      stroke(Math.max(1.2, size / 45), ink(clamp((.9 - t) / .06)));
    }
    if (name === "celebrate") for (let i = 0; i < 8; i++) {
      const spark = pulse(t, .05 + i % 3 * .08, .55);
      const angle = tau * i / 8 + .3, r = radius * (1.05 + (t - .05) * 1.1);
      const x = r * Math.cos(angle), y = r * Math.sin(angle), len = size / 34 * spark + .6;
      ctx.beginPath(); ctx.moveTo(x - len, y); ctx.lineTo(x + len, y); ctx.moveTo(x, y - len); ctx.lineTo(x, y + len);
      stroke(Math.max(.8, size / 90), ink(spark, i % 2 ? hot : cool));
    }
    if (ring) {
      ctx.beginPath(); ctx.arc(0, 0, radius * (1.8 - ring * .7), 0, tau);
      stroke(Math.max(1, size / 60), ink(ring * .7, cool));
    }
    for (let i = 0; i < crew; i++) {
      const angle = (motion.matches ? 0 : now * .0013) + i * tau / crew - 1.2;
      const r = size * .43;
      if (!motion.matches) {
        ctx.beginPath(); ctx.ellipse(0, 0, r, r * .82, 0, angle - .7, angle);
        stroke(Math.max(1, size / 50), ink(.35, hot));
      }
      dot(Math.cos(angle) * r, Math.sin(angle) * r * .82, Math.max(1.6, size / 26), ink(1, hot));
    }
  }

  function frame() {
    clearTimeout(timer);
    if (document.hidden || !visible.size) return;
    const now = performance.now();
    const still = motion.matches;
    // A scheduled draw may observe the new preference before its change event arrives.
    if (still) {
      reaction = undefined;
      notice = receive = -Infinity;
    } else if (reaction && now - began >= duration[reaction]) reaction = undefined;
    const reacting = reaction || now - notice < 900 || now - receive < 700;
    const fps = reacting ? 30 : busy || crew ? 20 : 6;
    const wait = 1000 / fps - (now - last);
    if (!still && wait > 0) {
      timer = setTimeout(frame, Math.ceil(wait));
      return;
    }
    const dt = Math.min(now - last, 200);
    last = now;
    const name = reaction || (listening ? "listening" : busy ? "working" : "idle");
    const target = targets[name];
    pose = pose.map((value, i) => still ? target[i] : value + (target[i] - value) * (1 - Math.exp(-dt / 350)));
    heat += (Number(busy) - heat) * (still ? 1 : 1 - Math.exp(-dt / 800));
    if (!still) {
      a += pose[0] * dt / 1000;
      b += pose[1] * dt / 1000;
      if (now > blink + 160) blink = now + 2600 + Math.random() * 3200;
    }
    colors ??= palette();
    for (const canvas of visible) if (canvas.clientWidth) draw(canvas, now, name, reaction ? (now - began) / duration[name] : 0);
    if (!still) timer = setTimeout(frame, Math.ceil(1000 / fps));
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    frame();
  });
  for (const canvas of root.querySelectorAll("canvas.first-mate")) observer.observe(canvas);
  document.addEventListener("visibilitychange", frame);
  motion.addEventListener("change", frame);
  const message = root.querySelector("#axr-message textarea");
  message.addEventListener("focus", () => { listening = true; reaction = undefined; frame(); });
  message.addEventListener("blur", () => { listening = false; frame(); });
  return {
    theme() { colors = palette(); frame(); },
    state(next, count) {
      if (next === busy && count === crew) return;
      busy = next; crew = count; frame();
    },
    emote(name) {
      if (motion.matches || listening || !Object.hasOwn(duration, name)) return;
      reaction = name; began = performance.now(); frame();
    },
    notice() { if (!motion.matches) { notice = performance.now(); frame(); } },
    receive() { if (!motion.matches) { receive = performance.now(); frame(); } },
  };
}
