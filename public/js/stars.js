/* Layered canvas starfield: parallax, twinkle and shooting stars. */

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

export function initStarfield(canvas) {
  const ctx = canvas.getContext("2d");
  let width = 0;
  let height = 0;
  let dpr = 1;
  let layers = [];
  let shooting = [];
  let glow = null;
  let frame = 0;
  let last = 0;
  let pointer = { x: 0, y: 0, tx: 0, ty: 0 };

  function makeLayer(count, depth) {
    const stars = [];
    for (let i = 0; i < count; i += 1) {
      stars.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.4 + Math.random() * (depth > 0.7 ? 1.5 : 1),
        depth,
        phase: Math.random() * Math.PI * 2,
        speed: 0.4 + Math.random() * 1.6,
        hue: Math.random() > 0.78 ? (Math.random() > 0.5 ? 190 : 320) : 0,
      });
    }
    return { count, depth, stars };
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const area = width * height;
    const base = Math.max(120, Math.min(460, Math.round(area / 4200)));
    layers = [
      makeLayer(Math.round(base * 0.55), 0.35),
      makeLayer(Math.round(base * 0.3), 0.65),
      makeLayer(Math.round(base * 0.15), 1),
    ];
    glow = ctx.createRadialGradient(width * 0.5, height * 0.45, 0, width * 0.5, height * 0.45, Math.max(width, height) * 0.7);
    glow.addColorStop(0, "rgba(120, 90, 220, 0.10)");
    glow.addColorStop(1, "rgba(120, 90, 220, 0)");
  }

  function starColor(star, alpha) {
    if (star.hue === 190) return `rgba(165, 243, 252, ${alpha})`;
    if (star.hue === 320) return `rgba(249, 168, 212, ${alpha})`;
    return `rgba(255, 255, 255, ${alpha})`;
  }

  function draw(time) {
    const t = time / 1000;
    ctx.clearRect(0, 0, width, height);

    if (glow) {
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);
    }

    pointer.x += (pointer.tx - pointer.x) * 0.045;
    pointer.y += (pointer.ty - pointer.y) * 0.045;

    for (const layer of layers) {
      const px = pointer.x * layer.depth * 26;
      const py = pointer.y * layer.depth * 26;
      for (const star of layer.stars) {
        const twinkle = 0.5 + 0.5 * Math.sin(t * star.speed + star.phase);
        const alpha = 0.25 + twinkle * 0.7 * layer.depth + 0.1;
        const x = star.x + px;
        const y = star.y + py;
        ctx.beginPath();
        ctx.arc(x, y, star.r, 0, Math.PI * 2);
        ctx.fillStyle = starColor(star, Math.min(1, alpha));
        ctx.fill();

        if (star.r > 1.1) {
          ctx.beginPath();
          ctx.arc(x, y, star.r * 3.4, 0, Math.PI * 2);
          const g = ctx.createRadialGradient(x, y, 0, x, y, star.r * 3.4);
          g.addColorStop(0, starColor(star, 0.22 * twinkle));
          g.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = g;
          ctx.fill();
        }
      }
    }

    if (!reduceMotion.matches) {
      spawnShooting(t);
      for (const s of shooting) {
        s.x += s.vx;
        s.y += s.vy;
        s.life -= 1;
        const tailX = s.x - s.vx * 9;
        const tailY = s.y - s.vy * 9;
        const grad = ctx.createLinearGradient(tailX, tailY, s.x, s.y);
        grad.addColorStop(0, "rgba(255,255,255,0)");
        grad.addColorStop(0.6, "rgba(200, 190, 255, 0.55)");
        grad.addColorStop(1, "rgba(255,255,255,0.95)");
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
      }
      shooting = shooting.filter((s) => s.life > 0 && s.x < width + 200 && s.y < height + 200);
    }
  }

  let nextShoot = 4;

  function spawnShooting(t) {
    if (t < nextShoot) return;
    nextShoot = t + 4 + Math.random() * 8;
    if (shooting.length > 2) return;
    const speed = 9 + Math.random() * 7;
    const angle = Math.PI / 4 + (Math.random() - 0.5) * 0.5;
    shooting.push({
      x: Math.random() * width * 0.8,
      y: Math.random() * height * 0.35,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 55 + Math.random() * 40,
    });
  }

  function loop(time) {
    if (!document.hidden) {
      if (time - last > 16) {
        draw(time);
        last = time;
      }
    }
    frame = requestAnimationFrame(loop);
  }

  function onPointerMove(event) {
    pointer.tx = (event.clientX / window.innerWidth - 0.5) * 2;
    pointer.ty = (event.clientY / window.innerHeight - 0.5) * 2;
  }

  resize();
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("deviceorientation", (event) => {
    if (typeof event.gamma !== "number") return;
    pointer.tx = Math.max(-1, Math.min(1, event.gamma / 45));
    pointer.ty = Math.max(-1, Math.min(1, ((event.beta || 0) - 45) / 45));
  });

  if (reduceMotion.matches) {
    draw(0);
    reduceMotion.addEventListener("change", () => {
      if (reduceMotion.matches) draw(performance.now());
    });
    window.addEventListener("resize", () => draw(performance.now()), { passive: true });
  } else {
    frame = requestAnimationFrame(loop);
  }

  return () => cancelAnimationFrame(frame);
}
