"use client";

import { useEffect, useRef } from "react";

/**
 * WebGL liquid glass for the ticket card.
 *
 * The card's shape is a rounded-rectangle SDF. Near the edge a pill-bevel height field gives a
 * surface normal; the backdrop is refracted through it (stronger toward the rim, split per colour
 * channel for chromatic aberration), then a Fresnel rim and a pointer-following specular are added.
 *
 * The backdrop is drawn in the shader rather than screenshotted from the DOM: behind the card
 * there is only the page's night background and the brand glow, so we render those (slowly
 * drifting brand light + faint hairlines that make the bending visible). No html2canvas, nothing
 * goes stale when prices tick.
 *
 * Falls back to the CSS card when WebGL is missing; renders one still frame under reduced motion;
 * pauses when off screen or the tab is hidden.
 */

const VERT = `
attribute vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
uniform vec2 uRes;      // canvas size, device px
uniform float uTime;
uniform vec2 uMouse;    // device px, origin top-left; (-1,-1) when away
uniform vec3 uBrand;    // 0..1
uniform float uRadius;  // device px
uniform float uDpr;

float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Cheap value noise for the drifting light.
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}

// What sits behind the card: night, the brand glow drifting, and faint diagonal hairlines.
vec3 backdrop(vec2 px) {
  vec2 uv = px / uRes;
  vec3 night = vec3(0.063, 0.071, 0.082);
  float t = uTime * 0.05;
  vec2 c1 = vec2(0.85 + 0.08 * sin(t * 1.3), -0.05 + 0.06 * cos(t));
  vec2 c2 = vec2(0.10 + 0.10 * cos(t * 0.9), 0.95 + 0.05 * sin(t * 1.1));
  float g1 = exp(-dot(uv - c1, uv - c1) * 4.5);
  float g2 = exp(-dot(uv - c2, uv - c2) * 6.0);
  float n = noise(uv * 3.0 + t) * 0.5 + noise(uv * 7.0 - t * 1.4) * 0.25;
  // Brand light kept faint: a hint of the company colour, not a coloured card.
  vec3 col = night + uBrand * (g1 * 0.16 + g2 * 0.06) * (0.8 + n * 0.4);
  float d = (px.x + px.y) / (14.0 * uDpr);
  float line = smoothstep(0.92, 1.0, abs(fract(d) - 0.5) * 2.0);
  col += vec3(0.9, 0.92, 0.84) * line * 0.022;
  return col;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 hs = uRes * 0.5;
  vec2 p = px - hs;
  float d = sdRoundRect(p, hs - 1.0, uRadius);
  if (d > 0.5) { gl_FragColor = vec4(0.0); return; }

  // Normal from the SDF gradient, scaled by a pill bevel that is strongest at the rim.
  float e = 1.0;
  vec2 g = vec2(
    sdRoundRect(p + vec2(e, 0), hs - 1.0, uRadius) - sdRoundRect(p - vec2(e, 0), hs - 1.0, uRadius),
    sdRoundRect(p + vec2(0, e), hs - 1.0, uRadius) - sdRoundRect(p - vec2(0, e), hs - 1.0, uRadius)
  );
  // On the medial axis (the centre line of a tall card) the gradient cancels to zero;
  // normalising that gives NaN on mediump GPUs and draws a black line. No slope there anyway.
  float gl = length(g);
  vec2 grad = gl > 1e-3 ? g / gl : vec2(0.0);
  float bevel = 34.0 * uDpr;
  float k = clamp(1.0 + d / bevel, 0.0, 1.0);   // 0 deep inside, 1 at the edge
  float slope = k * k * k;

  // Refraction: pull the backdrop inward at the rim, one offset per channel.
  float strength = 46.0 * uDpr;
  vec2 off = -grad * slope * strength;
  float ca = 0.18;
  vec3 col;
  col.r = backdrop(px + off * (1.0 + ca)).r;
  col.g = backdrop(px + off).g;
  col.b = backdrop(px + off * (1.0 - ca)).b;

  // Body tint: a touch of frost so the card reads as a surface.
  col = mix(col, vec3(0.09, 0.10, 0.11), 0.3);

  // Fresnel rim + a thin inner highlight line along the top edge.
  float rim = smoothstep(-2.5 * uDpr, 0.0, d) * 0.22 + slope * 0.10;
  float topLight = smoothstep(-1.5 * uDpr, 0.0, d) * clamp(-grad.y, 0.0, 1.0) * 0.35;
  col += vec3(1.0) * (rim + topLight) * 0.6;

  // Specular that follows the pointer, falling back to the top-right light.
  vec2 L = uMouse.x < 0.0 ? vec2(uRes.x * 0.82, uRes.y * -0.1) : uMouse;
  float s = exp(-dot(px - L, px - L) / (2.0 * pow(160.0 * uDpr, 2.0)));
  col += mix(vec3(1.0), uBrand, 0.15) * s * (0.04 + slope * 0.3);

  float a = 1.0 - smoothstep(-0.5, 0.5, d);
  gl_FragColor = vec4(col * a, a);
}
`;

function brandRgb(el: HTMLElement): [number, number, number] {
  const v = getComputedStyle(el).getPropertyValue("--brand").trim() || "#4f9ca6";
  const m = v.match(/^#([0-9a-f]{6})$/i);
  if (!m) return [0.31, 0.61, 0.65];
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function LiquidGlass({ radius = 24 }: { radius?: number }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    // A fresh canvas per mount: a context lost in a previous cleanup (React dev runs effects
    // twice) can't be revived, and a lost WebGL canvas paints white over the card.
    const canvas = document.createElement("canvas");
    canvas.className = "lg-canvas";
    canvas.setAttribute("aria-hidden", "true");
    const gl = canvas.getContext("webgl", { premultipliedAlpha: true, antialias: false, alpha: true });
    if (!gl) return;
    const lost = (e: Event) => {
      e.preventDefault();
      canvas.remove();
      delete host.dataset.gl;
    };
    canvas.addEventListener("webglcontextlost", lost);

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    let prog: WebGLProgram;
    try {
      prog = gl.createProgram()!;
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    } catch (e) {
      console.warn("[LiquidGlass] shader failed, keeping the CSS card:", e);
      return;
    }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = u("uRes"), uTime = u("uTime"), uMouse = u("uMouse"), uBrand = u("uBrand"), uRadius = u("uRadius"), uDpr = u("uDpr");

    host.prepend(canvas);
    host.dataset.gl = "on";
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let mouse: [number, number] = [-1, -1];
    let target: [number, number] = [-1, -1];
    const brand = brandRgb(host);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const size = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(host.clientWidth * dpr));
      const h = Math.max(1, Math.round(host.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
    };

    const draw = (t: number) => {
      // Ease the light toward the pointer so it glides rather than jumps.
      if (target[0] < 0) mouse = [-1, -1];
      else if (mouse[0] < 0) mouse = [...target];
      else mouse = [mouse[0] + (target[0] - mouse[0]) * 0.12, mouse[1] + (target[1] - mouse[1]) * 0.12];
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, still ? 0 : t / 1000);
      gl.uniform2f(uMouse, mouse[0], mouse[1]);
      gl.uniform3f(uBrand, brand[0], brand[1], brand[2]);
      gl.uniform1f(uRadius, radius * dpr);
      gl.uniform1f(uDpr, dpr);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    let raf = 0;
    let visible = true;
    const loop = (t: number) => {
      raf = 0;
      draw(t);
      if (!still && visible && document.visibilityState === "visible") raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(loop);
    };

    const ro = new ResizeObserver(() => (size(), kick()));
    ro.observe(host);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      if (visible) kick();
    });
    io.observe(host);
    const onMove = (e: PointerEvent) => {
      const r = host.getBoundingClientRect();
      target = [(e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr];
      kick();
    };
    const onLeave = () => {
      target = [-1, -1];
      kick();
    };
    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerleave", onLeave);
    document.addEventListener("visibilitychange", kick);
    size();
    kick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("visibilitychange", kick);
      delete host.dataset.gl;
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.remove();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [radius]);

  // Only a marker to find the card; the canvas is created and owned by the effect.
  return <span ref={ref} hidden />;
}
