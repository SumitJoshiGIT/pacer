"use client";

import { useEffect, useRef, useState } from "react";

const VERTEX_SHADER = `#version 300 es
precision highp float;

in vec3 aParticle; // grid u, grid v, per-particle seed

uniform float uTime;
uniform float uAspect;
uniform float uViewportHeight;
uniform float uParticleScale;

out float vLight;
out float vFade;

const float CAMERA_HEIGHT = 5.4;
const float CAMERA_PITCH = 0.3;
const float FOCAL = 1.55;
const float NEAR_DEPTH = 1.5;
const float FAR_DEPTH = 46.0;
const float CURRENT_SPEED = 0.16;
const vec3 SUN = normalize(vec3(-0.74, 0.46, -0.5));

// Sharp crests and broad troughs, like real swell: exp(sin) spends most of its
// cycle low and peaks briefly, where a plain sine would look like corrugation.
float swell(vec2 p, vec2 direction, float frequency, float speed, float amplitude, float t) {
  return amplitude * (exp(sin(dot(p, direction) * frequency + t * speed)) - 1.0);
}

float seaHeight(vec2 p, float t) {
  // The warp bends the wave fronts so no line stays straight for long.
  p += 0.9 * vec2(sin(p.y * 0.23 + t * 0.13), cos(p.x * 0.19 - t * 0.11));
  float h = swell(p, vec2(0.92, 0.39), 0.34, 0.52, 0.48, t);
  h += swell(p, vec2(0.56, 0.83), 0.53, 0.67, 0.27, t);
  h += swell(p, vec2(-0.37, 0.93), 0.81, 0.81, 0.14, t);
  h += swell(p, vec2(0.99, -0.14), 1.27, 1.03, 0.075, t);
  return h - 0.75;
}

// Walks towards the sun and darkens this point when a swell stands in the way,
// which is what makes the shadows travel with the water.
float sunVisibility(vec2 p, float h, float t) {
  float blocked = 0.0;
  for (int i = 1; i <= 7; i++) {
    float distanceAlong = float(i) * 0.95;
    vec2 sample2 = p + SUN.xz * distanceAlong;
    float rayHeight = h + SUN.y * distanceAlong;
    float clearance = seaHeight(sample2, t) - rayHeight;
    blocked = max(blocked, smoothstep(-0.05, 0.3, clearance));
  }
  return 1.0 - blocked;
}

void main() {
  float depth = NEAR_DEPTH + (FAR_DEPTH - NEAR_DEPTH) * pow(aParticle.y, 1.5);

  // The field widens with depth so its edges stay off screen, and a particle
  // leaving one side of it re-enters on the other.
  float halfWidth = (depth + CAMERA_HEIGHT) * uAspect / FOCAL * 1.3 + 2.0;
  float x = mod((aParticle.x + (aParticle.z - 0.5) * 0.006) * 2.0 * halfWidth + uTime * CURRENT_SPEED, 2.0 * halfWidth) - halfWidth;
  vec2 rest = vec2(x, -depth + (fract(aParticle.z * 7.3) - 0.5) * 0.12);

  float h = seaHeight(rest, uTime);

  // Particles circle as a wave passes rather than only bobbing, which is how
  // water actually moves and what makes the surface read as one body.
  const float e = 0.16;
  float hx = seaHeight(rest + vec2(e, 0.0), uTime);
  float hz = seaHeight(rest + vec2(0.0, e), uTime);
  vec2 slope = vec2(hx - h, hz - h) / e;
  vec3 position = vec3(rest.x - slope.x * 0.2, h, rest.y - slope.y * 0.2);

  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
  float direct = max(dot(normal, SUN), 0.0);
  float visibility = sunVisibility(rest, h, uTime);
  float crest = smoothstep(-0.7, 0.35, h);
  float sunlit = smoothstep(0.1, 0.62, direct) * visibility;
  vLight = clamp(0.05 + 1.2 * sunlit * (0.78 + 0.4 * crest), 0.0, 1.0);

  vec3 view = position - vec3(0.0, CAMERA_HEIGHT, 0.0);
  float cosine = cos(CAMERA_PITCH);
  float sine = sin(CAMERA_PITCH);
  vec3 camera = vec3(view.x, view.y * cosine - view.z * sine, view.y * sine + view.z * cosine);
  float distanceAway = max(-camera.z, 0.1);

  gl_Position = vec4(camera.x * FOCAL / uAspect, camera.y * FOCAL, 0.0, distanceAway);

  float size = uParticleScale * (0.82 + 0.36 * fract(aParticle.z * 13.7));
  gl_PointSize = min(size * uViewportHeight / pow(distanceAway, 0.86), 46.0);

  vFade = 1.0 - smoothstep(FAR_DEPTH * 0.55, FAR_DEPTH, depth);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in float vLight;
in float vFade;

out vec4 fragColor;

const vec3 SPHERE_LIGHT = normalize(vec3(-0.55, 0.62, 0.56));
const vec3 DEEP_WATER = vec3(0.012, 0.024, 0.04);

void main() {
  vec2 coord = gl_PointCoord * 2.0 - 1.0;
  coord.y = -coord.y;
  float radiusSquared = dot(coord, coord);
  if (radiusSquared > 1.0) discard;

  // A ball's surface normal, so each particle is lit like a solid sphere
  // instead of being a flat disc.
  vec3 normal = vec3(coord, sqrt(1.0 - radiusSquared));
  float diffuse = max(dot(normal, SPHERE_LIGHT), 0.0);
  float highlight = pow(max(dot(reflect(-SPHERE_LIGHT, normal), vec3(0.0, 0.0, 1.0)), 0.0), 24.0);

  float lit = vLight * (0.74 + 0.6 * diffuse) + highlight * vLight * 0.5;
  vec3 color = mix(DEEP_WATER, vec3(1.0), clamp(lit, 0.0, 1.0));

  float radius = sqrt(radiusSquared);
  float edge = 1.0 - smoothstep(1.0 - 2.0 * fwidth(radius), 1.0, radius);
  float alpha = edge * vFade;
  fragColor = vec4(color * alpha, alpha);
}
`;

const PARTICLES_PER_CSS_PIXEL = 0.04;
const MIN_PARTICLES = 12_000;
const MAX_PARTICLES = 60_000;
const MAX_PIXEL_RATIO = 1.75;
// A strong swell is already in frame on the first frame and in a reduced-motion still.
const START_TIME = 47;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  console.warn("[particle-sea] shader failed to compile", gl.getShaderInfoLog(shader));
  gl.deleteShader(shader);
  return null;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn("[particle-sea] program failed to link", gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

/** Far rows first: blending paints them back to front, so no depth buffer is needed. */
export function buildParticles(count: number, aspect: number): Float32Array {
  const columns = Math.max(2, Math.round(Math.sqrt(count * Math.max(aspect, 0.6) * 1.4)));
  const rows = Math.max(2, Math.floor(count / columns));
  const particles = new Float32Array(rows * columns * 3);
  let offset = 0;
  for (let row = 0; row < rows; row += 1) {
    const v = 1 - row / (rows - 1);
    for (let column = 0; column < columns; column += 1) {
      particles[offset] = column / columns;
      particles[offset + 1] = v;
      particles[offset + 2] = Math.random();
      offset += 3;
    }
  }
  return particles;
}

/**
 * The home hero's sea: white spheres carried on one moving surface, with
 * shadows cast by the swells. Raw WebGL2, so the landing page takes on no 3D
 * library. Stops drawing while off screen or in a hidden tab, renders a single
 * still for reduced motion, and leaves the hero's own background showing when
 * WebGL isn't available.
 */
export function ParticleSea({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl2", { alpha: true, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: "low-power" });
    if (!canvas || !gl) return;

    const program = createProgram(gl);
    const vertexArray = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!program || !vertexArray || !buffer) return;

    gl.useProgram(program);
    gl.bindVertexArray(vertexArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const attribute = gl.getAttribLocation(program, "aParticle");
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 3, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    const uniforms = {
      time: gl.getUniformLocation(program, "uTime"),
      aspect: gl.getUniformLocation(program, "uAspect"),
      viewportHeight: gl.getUniformLocation(program, "uViewportHeight"),
      particleScale: gl.getUniformLocation(program, "uParticleScale"),
    };

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let particleCount = 0;
    let frame = 0;
    let visible = true;
    let lastTimestamp: number | null = null;
    let seaTime = START_TIME;

    const draw = () => {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(uniforms.time, seaTime);
      gl.drawArrays(gl.POINTS, 0, particleCount);
    };

    const resize = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (width === 0 || height === 0) return;
      const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      gl.viewport(0, 0, canvas.width, canvas.height);

      const aspect = width / height;
      const target = Math.min(MAX_PARTICLES, Math.max(MIN_PARTICLES, width * height * PARTICLES_PER_CSS_PIXEL));
      const particles = buildParticles(target, aspect);
      gl.bufferData(gl.ARRAY_BUFFER, particles, gl.STATIC_DRAW);
      particleCount = particles.length / 3;

      gl.uniform1f(uniforms.aspect, aspect);
      gl.uniform1f(uniforms.viewportHeight, canvas.height);
      // Thinner fields get bigger spheres, so a phone still reads as water.
      gl.uniform1f(uniforms.particleScale, 0.058 * Math.sqrt(MAX_PARTICLES / target));
      draw();
    };

    const tick = (timestamp: number) => {
      frame = 0;
      // Capped so returning to the tab continues the swell rather than jumping it.
      seaTime += Math.min((timestamp - (lastTimestamp ?? timestamp)) / 1000, 0.05);
      lastTimestamp = timestamp;
      draw();
      schedule();
    };

    const schedule = () => {
      if (frame || !visible || document.hidden || reducedMotion.matches) {
        lastTimestamp = frame ? lastTimestamp : null;
        return;
      }
      frame = requestAnimationFrame(tick);
    };

    const onLost = (event: Event) => {
      // Asks the browser to restore the context; a restore needs a fresh setup,
      // and the hero's own background stays behind it until then.
      event.preventDefault();
      cancelAnimationFrame(frame);
      frame = 0;
      setReady(false);
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    intersectionObserver.observe(canvas);
    document.addEventListener("visibilitychange", schedule);
    reducedMotion.addEventListener("change", schedule);
    canvas.addEventListener("webglcontextlost", onLost);

    resize();
    schedule();
    setReady(true);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener("visibilitychange", schedule);
      reducedMotion.removeEventListener("change", schedule);
      canvas.removeEventListener("webglcontextlost", onLost);
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(vertexArray);
      gl.deleteProgram(program);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`transition-opacity duration-[1800ms] ease-out motion-reduce:transition-none ${ready ? "opacity-100" : "opacity-0"} ${className ?? ""}`}
    />
  );
}
