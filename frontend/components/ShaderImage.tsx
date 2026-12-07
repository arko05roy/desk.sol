"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

/**
 * One WebGL plane, two modes.
 *  mode 0 "portal": hero.png split into sky / grass / door layers that zoom toward the door at
 *         different rates (far, close, mid). The door is a window into a second image (`portal`),
 *         locked to the screen like a real opening. At progress 1 the door fills the screen and the
 *         second image is shown full-bleed, so the next section (same image, CSS cover) continues it.
 *  mode 1 "scene": a single image.
 *  Both: a dot-matrix pass (image sampled into luminance-sized dots) mixed by `uDots`
 *  (mode 0: the load-in reveal, mode 1: scroll progress).
 * Renders on demand only.
 */

const VERT = `
attribute vec2 a;
varying vec2 vUv;
void main(){ vUv = vec2(a.x*.5+.5, .5-a.y*.5); gl_Position = vec4(a,0.,1.); }`;

const FRAG = `
precision mediump float;
uniform sampler2D uTex, uTex2;
uniform vec2 uRes, uFocus;
uniform float uAsp, uAsp2, uP, uMode, uCell, uZoom, uDots, uHasPortal;
uniform vec4 uPatch;
uniform vec2 uPatchOff;
varying vec2 vUv;

vec2 coverA(vec2 uv, float ia, vec2 f){
  float ca = uRes.x/uRes.y;
  vec2 s = ca > ia ? vec2(1., ia/ca) : vec2(ca/ia, 1.);
  vec2 c = clamp(f, s*.5, 1.-s*.5);
  return (uv-.5)*s + c;
}
vec2 cover(vec2 uv){
  vec2 r = coverA(uv, uAsp, uFocus);
  return vec2(.5,1.) + (r-vec2(.5,1.))/uZoom;
}
vec3 tex(vec2 uv){
  vec3 o = texture2D(uTex, uv).rgb;
  if (uv.x>uPatch.x && uv.x<uPatch.z && uv.y>uPatch.y && uv.y<uPatch.w) {
    // feather the patch into the photo so its edges don't show
    float f = .022;
    float w = smoothstep(0., f, uv.y-uPatch.y) * smoothstep(0., f, uPatch.w-uv.y)
            * smoothstep(0., f*.6, uv.x-uPatch.x) * smoothstep(0., f*.6, uPatch.z-uv.x);
    return mix(o, texture2D(uTex, uv + uPatchOff).rgb, w);
  }
  return o;
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
float lum(vec3 c){ return dot(c, vec3(.299,.587,.114)); }

vec3 scene(vec2 sv){
  if (uMode > .5) return tex(cover(sv));
  vec2 base = cover(sv);
  vec2 c = vec2(.5, .728);            // door centre in the photo
  float hz = .772;                     // horizon
  float e = uP*uP;
  float zs = 1. + uP*1.2;              // far: sky drifts
  float zg = 1. + uP*4.;               // close: grass rushes
  float zd = 1. + pow(uP, 2.2)*95.;    // mid: the door comes at you
  vec3 col;
  vec2 ug = c + (base-c)/zg;
  if (ug.y > hz) col = tex(ug);
  else { vec2 us = c + (base-c)/zs; us.y = min(us.y, hz-.006); col = tex(us); }
  // light falls off as you approach the opening
  col *= 1. - e*.45;
  vec2 ud = c + (base-c)/zd;
  vec4 door = vec4(.4845, .683, .5156, hz);
  // warm light leaking from the door's edges onto sky and grass: the one light source
  vec2 dq = max(max(door.xy - ud, ud - door.zw), 0.) * vec2(uAsp, 1.);
  float dd = length(dq);
  float inside = step(door.x, ud.x)*step(ud.x, door.z)*step(door.y, ud.y)*step(ud.y, door.w);
  col += vec3(1., .78, .5) * (exp(-dd*55.)*.55 + exp(-dd*12.)*.12) * (1.-inside) * (1.-smoothstep(.0, .6, uP));
  if (ud.x > door.x && ud.x < door.z && ud.y > door.y && ud.y < door.w) {
    if (uHasPortal > .5) {
      // the world behind the door, screen-locked, slowly settling to 1:1
      vec2 pv = .5 + (sv-.5)/(1.35 - .35*smoothstep(.2, 1., uP)); // zoomed in, settling to 1:1, never samples off the edge
      vec3 w = texture2D(uTex2, coverA(pv, uAsp2, vec2(.5))).rgb;
      // thin dark frame so it reads as an opening, fading as it fills the screen
      vec2 dl = min(ud - door.xy, door.zw - ud) / vec2(door.z-door.x, door.w-door.y);
      float frame = smoothstep(.0, .05, min(dl.x, dl.y));
      col = mix(vec3(.035), w, mix(frame, 1., smoothstep(.75, .95, uP)));
    } else col = vec3(.035);
  }
  return col;
}

void main(){
  vec3 full = scene(vUv);
  vec3 col = full;
  if (uDots < .999) {
    vec2 cell = floor(gl_FragCoord.xy / uCell);
    vec2 cc = (cell + .5) * uCell;
    vec2 cuv = vec2(cc.x/uRes.x, 1. - cc.y/uRes.y);
    vec3 sc = scene(cuv);
    // dots grow from the centre outward during the reveal
    float grow = clamp(uDots*1.6 - length(cuv-.5)*.9, 0., 1.);
    float r = uCell*.5*(.2 + .8*lum(sc))*(.35 + .65*grow);
    float m = 1. - smoothstep(r-1., r, length(gl_FragCoord.xy - cc));
    vec3 dots = mix(vec3(.043), sc, m);
    col = mix(dots, full, smoothstep(.6, 1., uDots));
  }
  col += (hash(gl_FragCoord.xy) - .5) * .06;  // film grain, like the brand photos
  gl_FragColor = vec4(col, 1.);
}`;

export type ShaderHandle = { setProgress: (p: number) => void; setDots: (d: number) => void };

type Props = {
  src: string;
  /** Mode 0 only: the image seen through the door. */
  portal?: string;
  mode: 0 | 1;
  focus?: [number, number];
  initial?: number;
  initialDots?: number;
  className?: string;
  /** Paint over a baked-in element: [x0,y0,x1,y1] in image UV, filled from `patchOffset`. */
  patch?: [number, number, number, number];
  patchOffset?: [number, number];
  /** Apply `patch` only when the canvas is at most this many CSS px wide. */
  patchMaxWidth?: number;
  zoom?: number;
  /** Image-UV y the visible area must not reach above (zooms in from the bottom to keep it out). */
  minTop?: number;
};

function loadTexture(gl: WebGLRenderingContext, unit: number, src: string, onReady: (aspect: number) => void) {
  const t = gl.createTexture();
  const img = new Image();
  img.onload = () => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    onReady(img.width / img.height);
  };
  img.src = src;
  return t;
}

export const ShaderImage = forwardRef<ShaderHandle, Props>(function ShaderImage(
  { src, portal, mode, focus = [0.5, 0.5], initial = 0, initialDots, className, patch = [0, 0, 0, 0], patchOffset = [0, 0], patchMaxWidth, zoom = 1, minTop },
  ref
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const progress = useRef(initial);
  const dots = useRef(initialDots ?? (mode === 1 ? initial : 1));
  const draw = useRef<() => void>(() => {});

  useImperativeHandle(ref, () => ({
    setProgress(p) {
      if (Math.abs(p - progress.current) < 0.0005) return;
      progress.current = p;
      if (mode === 1) dots.current = p;
      draw.current();
    },
    setDots(d) {
      dots.current = d;
      draw.current();
    },
  }));

  useEffect(() => {
    const el = canvas.current!;
    const gl = el.getContext("webgl", { antialias: false, premultipliedAlpha: false });
    if (!gl) {
      el.dataset.failed = "true"; // CSS shows the static fallback
      return;
    }
    const sh = (type: number, s: string) => {
      const o = gl.createShader(type)!;
      gl.shaderSource(o, s);
      gl.compileShader(o);
      return o;
    };
    const prog = gl.createProgram()!;
    const vs = sh(gl.VERTEX_SHADER, VERT);
    const fs = sh(gl.FRAGMENT_SHADER, FRAG);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const u = (n: string) => gl.getUniformLocation(prog, n);
    gl.uniform1f(u("uMode"), mode);
    gl.uniform2f(u("uFocus"), focus[0], focus[1]);
    gl.uniform4f(u("uPatch"), patch[0], patch[1], patch[2], patch[3]);
    gl.uniform2f(u("uPatchOff"), patchOffset[0], patchOffset[1]);
    gl.uniform1f(u("uZoom"), zoom);
    gl.uniform1i(u("uTex"), 0);
    gl.uniform1i(u("uTex2"), 1);
    gl.uniform1f(u("uHasPortal"), portal ? 1 : 0);
    gl.uniform1f(u("uAsp2"), 1);
    const uRes = u("uRes"), uP = u("uP"), uCell = u("uCell"), uDots = u("uDots");

    let pending = portal ? 2 : 1;
    const done = () => {
      if (--pending === 0) {
        el.dataset.ready = "true";
        draw.current();
      }
    };
    let asp = 1;
    // Zoom toward the bottom edge until nothing above `minTop` is in frame (cover crop at this size).
    const fitZoom = () => {
      if (minTop === undefined) return;
      const ca = el.width / Math.max(1, el.height);
      const sy = ca > asp ? asp / ca : 1;
      const top = Math.min(Math.max(focus[1], sy / 2), 1 - sy / 2) - sy / 2;
      gl.uniform1f(u("uZoom"), Math.max(zoom, (1 - top) / (1 - minTop)));
    };
    const t1 = loadTexture(gl, 0, src, (a) => { asp = a; gl.uniform1f(u("uAsp"), a); fitZoom(); done(); });
    const t2 = portal ? loadTexture(gl, 1, portal, (a) => { gl.uniform1f(u("uAsp2"), a); done(); }) : null;

    draw.current = () => {
      if (pending > 0) return;
      gl.uniform1f(uP, progress.current);
      gl.uniform1f(uDots, dots.current);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      el.width = Math.round(el.clientWidth * dpr);
      el.height = Math.round(el.clientHeight * dpr);
      gl.viewport(0, 0, el.width, el.height);
      gl.uniform2f(uRes, el.width, el.height);
      gl.uniform1f(uCell, Math.round((el.clientWidth < 700 ? 7 : 10) * dpr));
      if (patchMaxWidth !== undefined) {
        const on = el.clientWidth <= patchMaxWidth;
        gl.uniform4f(u("uPatch"), on ? patch[0] : 0, on ? patch[1] : 0, on ? patch[2] : 0, on ? patch[3] : 0);
      }
      fitZoom();
      draw.current();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    return () => {
      ro.disconnect();
      gl.deleteTexture(t1);
      if (t2) gl.deleteTexture(t2);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      draw.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, portal, mode]);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className={`shader ${className ?? ""}`}
      style={{ ["--fallback" as string]: `url(${src})` }}
    />
  );
});
