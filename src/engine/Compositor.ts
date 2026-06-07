export interface CompositeLayer {
  frame: VideoFrame;  // draw() closes this after uploading; pass a clone if you need the original
  opacity: number;    // 0–1
}

const VERT_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
uniform vec2 u_scale;   // letterbox scale (object-fit: contain)
varying vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_pos * u_scale, 0.0, 1.0);
}`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform float u_opacity;
varying vec2 v_uv;
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  gl_FragColor = vec4(c.rgb, c.a * u_opacity);
}`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(`Shader compile error: ${gl.getShaderInfoLog(s)}`);
  }
  return s;
}

export class Compositor {
  private gl: WebGLRenderingContext;
  private prog: WebGLProgram;
  private posLoc: number;
  private uvLoc: number;
  private texLoc: WebGLUniformLocation;
  private opacityLoc: WebGLUniformLocation;
  private scaleLoc: WebGLUniformLocation;
  private quadBuf: WebGLBuffer;
  private canvas: OffscreenCanvas;
  private width: number;
  private height: number;

  constructor(canvas: OffscreenCanvas, width = 1280, height = 720, opts: { preserveDrawingBuffer?: boolean } = {}) {
    this.canvas = canvas;
    this.width = width;
    this.height = height;
    canvas.width = width;
    canvas.height = height;

    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: opts.preserveDrawingBuffer ?? false });
    if (!gl) throw new Error('WebGL not available on OffscreenCanvas');
    this.gl = gl;

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vert);
    gl.attachShader(prog, frag);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
    }
    this.prog = prog;
    this.posLoc = gl.getAttribLocation(prog, 'a_pos');
    this.uvLoc = gl.getAttribLocation(prog, 'a_uv');
    this.texLoc = gl.getUniformLocation(prog, 'u_tex')!;
    this.opacityLoc = gl.getUniformLocation(prog, 'u_opacity')!;
    this.scaleLoc = gl.getUniformLocation(prog, 'u_scale')!;

    // Full-screen quad: 2 triangles (pos.xy + uv.xy interleaved)
    // NDC: (-1,-1) to (1,1); UV: (0,0) to (1,1) flipped vertically for WebGL
    const verts = new Float32Array([
      // x     y     u     v
      -1.0, -1.0,  0.0,  1.0,
       1.0, -1.0,  1.0,  1.0,
      -1.0,  1.0,  0.0,  0.0,
       1.0,  1.0,  1.0,  0.0,
    ]);
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.viewport(0, 0, width, height);
  }

  /**
   * Composite layers back-to-front (layers[0] = bottom / back-most).
   * First track in the doc = front-most, so callers should pass layers in
   * reverse doc-track order (last track first).
   * Calls frame.close() on each frame after uploading to texture.
   */
  draw(layers: CompositeLayer[]) {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!layers.length) return;

    gl.useProgram(this.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);

    const stride = 4 * Float32Array.BYTES_PER_ELEMENT;
    gl.enableVertexAttribArray(this.posLoc);
    gl.vertexAttribPointer(this.posLoc, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(this.uvLoc);
    gl.vertexAttribPointer(this.uvLoc, 2, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);

    gl.uniform1i(this.texLoc, 0);
    gl.activeTexture(gl.TEXTURE0);

    const canvasAspect = this.width / this.height;
    for (const layer of layers) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer.frame);

      // Letterbox (object-fit: contain) so the preview matches the exporter exactly,
      // regardless of how the frame's aspect compares to the project resolution.
      const fa = layer.frame.displayWidth / layer.frame.displayHeight;
      let sx = 1, sy = 1;
      if (fa > canvasAspect) sy = canvasAspect / fa; else sx = fa / canvasAspect;
      gl.uniform2f(this.scaleLoc, sx, sy);

      gl.uniform1f(this.opacityLoc, layer.opacity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      // Frame ownership rule (§5.3): close immediately after texture upload
      layer.frame.close();
      gl.deleteTexture(tex);
    }
  }

  resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    // Resize the BACKING STORE, not just the viewport — otherwise the preview is
    // stuck at the constructor resolution and only the drawn region changes.
    this.canvas.width = width;
    this.canvas.height = height;
    this.gl.viewport(0, 0, width, height);
  }

  get canvasWidth() { return this.width; }
  get canvasHeight() { return this.height; }
}
