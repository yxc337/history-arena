/* 3D 时空沙盘：球面地球 + 世界各国轮廓 + 朝代疆域 + 丝绸之路 + 落点交互
 * 依赖全局 THREE（static/vendor/three.min.js），无 addon，离线可跑。
 * 世界轮廓来自 static/js/world.js（Natural Earth 110m 烘焙，教学示意，非现行国界）。
 */
(function (global) {
  'use strict';

  const DEG = Math.PI / 180;
  const R = 1.0;

  function llToVec3(lat, lon, radius) {
    const phi = (90 - lat) * DEG;
    const theta = (lon + 180) * DEG;
    const r = radius === undefined ? R : radius;
    return new THREE.Vector3(
      -r * Math.sin(phi) * Math.cos(theta),
      r * Math.cos(phi),
      r * Math.sin(phi) * Math.sin(theta)
    );
  }

  function vec3ToLL(v) {
    const r = v.length() || 1;
    const lat = 90 - Math.acos(Math.max(-1, Math.min(1, v.y / r))) / DEG;
    let lon = Math.atan2(v.z, -v.x) / DEG - 180;
    while (lon < -180) lon += 360;
    while (lon > 180) lon -= 360;
    return { lat: lat, lon: lon };
  }

  /** 射线法判断点是否落在某国任一外环内（经纬度平面，教学判定） */
  function pointInCountry(lat, lon, country) {
    return (country.rings || []).some(ring => pointInRing(lat, lon, ring));
  }

  function pointInRing(lat, lon, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const yi = ring[i][0], xi = ring[i][1];
      const yj = ring[j][0], xj = ring[j][1];
      if (((yi > lat) !== (yj > lat)) &&
          (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function densifyRing(poly, maxStep) {
    if (!poly || poly.length < 3) return poly || [];
    const step = maxStep || 0.7;
    const out = [];
    const closed = poly.length > 3 && poly[0][0] === poly[poly.length - 1][0] && poly[0][1] === poly[poly.length - 1][1];
    const src = closed ? poly.slice(0, -1) : poly.slice();
    for (let i = 0; i < src.length; i++) {
      const a = src[i], b = src[(i + 1) % src.length];
      out.push(a);
      if (!closed && i === src.length - 1) break;
      const latDist = Math.abs(b[0] - a[0]);
      const lonDist = Math.abs(b[1] - a[1]) * Math.cos((a[0] + b[0]) * 0.5 * DEG);
      const n = Math.max(1, Math.ceil(Math.max(latDist, lonDist) / step));
      for (let j = 1; j < n; j++) {
        const t = j / n;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return out;
  }

  class HistoryGlobe {
    constructor(container, opts) {
      this.el = container;
      this.opts = opts || {};
      this.data = { dynasties: [], routes: {}, nodes: [], sites: [] };
      this.year = -221;
      this.current = null;
      this.labels = [];
      this.markersOn = true;
      this.routesOn = true;
      this.battlesOn = true;
      this.battlePlanOn = false;
      this.mapMode = 'silk';
      this.journeyActive = false;
      this.journeyCompleted = new Set();
      this.routeProgress = { land: 1, sea: 1 };
      this.userPick = null;
      this.userMarkerTheme = null;
      this.targetMarkerTheme = null;
      this.focusId = null;
      this._pulseUntil = 0;
      this._hoverCountry = null;
      this._hoverMesh = null;
      this._lastHoverAt = 0;
      this._lastFrameAt = 0;
      this._territoryFading = [];
      this.quality = localStorage.getItem('zj_scene_quality') ||
        ((window.innerWidth < 760 || (navigator.hardwareConcurrency || 8) <= 4) ? 'low' : 'high');

      // 相机（球坐标轨道）
      this.cam = { r: 2.72, phi: 56 * DEG, theta: -72 * DEG };
      this.camTarget = { r: 2.72, phi: 56 * DEG, theta: -72 * DEG };
      this.idleAt = performance.now();

      this._initRenderer();
      this._initLights();
      this._initGlobe();
      this._initStars();
      this._initGroups();
      this._bindEvents();
      this._animate = this._animate.bind(this);
      this._raf = requestAnimationFrame(this._animate);
      // 首帧同步绘制，且不重复创建动画循环
      this._renderFrame(performance.now());
    }

    /* ------------------------------------------------------------ 初始化 */
    _initRenderer() {
      this.renderer = new THREE.WebGLRenderer({ antialias: this.quality !== 'low', alpha: true });
      this.renderer.setPixelRatio(this.quality === 'low' ? 1 : Math.min(2, window.devicePixelRatio || 1));
      this.renderer.domElement.style.touchAction = 'none';
      this.el.appendChild(this.renderer.domElement);

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(0x040a12, 0.12);
      if (THREE.ACESFilmicToneMapping !== undefined) {
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.12;
      }
      if (THREE.sRGBEncoding !== undefined) this.renderer.outputEncoding = THREE.sRGBEncoding;
      this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 100);
      this.raycaster = new THREE.Raycaster();
      this.pointer = new THREE.Vector2();
      this._resize();
      window.addEventListener('resize', () => this._resize());
    }

    _initLights() {
      const ambient = new THREE.HemisphereLight(0xa8d8ef, 0x071018, 0.72);
      const key = new THREE.DirectionalLight(0xffe8bf, 1.65);
      key.position.set(3.5, 2.2, 2.8);
      const rim = new THREE.DirectionalLight(0x3fa6c8, 0.52);
      rim.position.set(-3, -1.5, -2);
      this.scene.add(ambient, key, rim);
    }

    _paintWorldCanvas(mode) {
      const scale = this.quality === 'low' ? 1 : 2;
      const canvas = document.createElement('canvas');
      canvas.width = 1024 * scale;
      canvas.height = 512 * scale;
      const ctx = canvas.getContext('2d', { alpha: false });
      const w = canvas.width, h = canvas.height;
      const xy = pt => [(pt[1] + 180) / 360 * w, (90 - pt[0]) / 180 * h];

      if (mode === 'specular') {
        ctx.fillStyle = '#d7e5ef';
        ctx.fillRect(0, 0, w, h);
      } else {
        const ocean = ctx.createLinearGradient(0, 0, 0, h);
        ocean.addColorStop(0, '#071522');
        ocean.addColorStop(0.42, '#0a2b40');
        ocean.addColorStop(0.62, '#0b3148');
        ocean.addColorStop(1, '#06141f');
        ctx.fillStyle = ocean;
        ctx.fillRect(0, 0, w, h);
        // 稳定的轻微海面颗粒，不依赖图片或网络资源。
        let seed = 73129;
        const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
        for (let i = 0; i < 5000 * scale; i++) {
          const x = rnd() * w, y = rnd() * h;
          ctx.fillStyle = `rgba(75,155,190,${0.012 + rnd() * 0.022})`;
          ctx.fillRect(x, y, scale, scale);
        }
      }

      const hash = name => Array.from(name || '').reduce((a, ch) => (a * 33 + ch.charCodeAt(0)) >>> 0, 5381);
      (global.WORLD_COUNTRIES || []).forEach(country => {
        const hv = hash(country.name);
        if (mode === 'specular') {
          ctx.fillStyle = '#17232a';
          ctx.strokeStyle = '#263840';
        } else {
          const light = 29 + hv % 9;
          const hue = 151 + hv % 24;
          ctx.fillStyle = `hsl(${hue}, ${19 + hv % 13}%, ${light}%)`;
          ctx.strokeStyle = 'rgba(150,199,198,0.48)';
        }
        ctx.lineWidth = (mode === 'specular' ? 0.45 : 0.72) * scale;
        (country.rings || []).forEach(ring => {
          if (!ring || ring.length < 3) return;
          ctx.beginPath();
          let prevLon = null;
          ring.forEach(pt => {
            const p = xy(pt);
            if (prevLon === null || Math.abs(pt[1] - prevLon) > 180) ctx.moveTo(p[0], p[1]);
            else ctx.lineTo(p[0], p[1]);
            prevLon = pt[1];
          });
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        });
      });

      if (mode !== 'specular') {
        // 陆地边缘微光与极地冷色，增强球体层次但不改变地理轮廓。
        const shade = ctx.createLinearGradient(0, 0, 0, h);
        shade.addColorStop(0, 'rgba(158,207,220,.18)');
        shade.addColorStop(.18, 'rgba(0,0,0,0)');
        shade.addColorStop(.82, 'rgba(0,0,0,0)');
        shade.addColorStop(1, 'rgba(136,190,211,.16)');
        ctx.fillStyle = shade;
        ctx.fillRect(0, 0, w, h);
      }
      return canvas;
    }

    _applyEarthTextures() {
      if (!this.globe) return;
      const old = this.earthTextures || {};
      const color = new THREE.CanvasTexture(this._paintWorldCanvas('color'));
      const specular = new THREE.CanvasTexture(this._paintWorldCanvas('specular'));
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy ?
        Math.min(4, this.renderer.capabilities.getMaxAnisotropy()) : 1;
      [color, specular].forEach(t => { t.anisotropy = maxAniso; t.needsUpdate = true; });
      if (THREE.sRGBEncoding !== undefined) color.encoding = THREE.sRGBEncoding;
      this.globe.material.map = color;
      this.globe.material.bumpMap = color;
      this.globe.material.bumpScale = this.quality === 'low' ? 0.003 : 0.006;
      this.globe.material.specularMap = specular;
      this.globe.material.needsUpdate = true;
      this.earthTextures = { color, specular };
      Object.keys(old).forEach(k => old[k] && old[k].dispose && old[k].dispose());
    }

    _makeCloudTexture() {
      const canvas = document.createElement('canvas');
      canvas.width = 1024;
      canvas.height = 512;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(canvas.width, canvas.height);
      for (let y = 0; y < canvas.height; y++) {
        const latFade = Math.sin(Math.PI * y / canvas.height);
        for (let x = 0; x < canvas.width; x++) {
          const n = Math.sin(x * 0.022 + Math.sin(y * 0.041) * 2.1) +
            Math.sin(y * 0.057 + x * 0.009) + Math.sin((x + y) * 0.014);
          const a = Math.max(0, Math.min(1, (n - 0.25) / 2.1)) * 178 * latFade;
          const i = (y * canvas.width + x) * 4;
          img.data[i] = 219; img.data[i + 1] = 237; img.data[i + 2] = 248;
          img.data[i + 3] = a;
        }
      }
      ctx.putImageData(img, 0, 0);
      return new THREE.CanvasTexture(canvas);
    }

    _initGlobe() {
      const geo = new THREE.SphereGeometry(R, this.quality === 'low' ? 64 : 128, this.quality === 'low' ? 40 : 80);
      const mat = new THREE.MeshPhongMaterial({
        color: 0xffffff,
        emissive: 0x030b12,
        specular: 0x78a9bd,
        shininess: 24,
        transparent: false
      });
      this.globe = new THREE.Mesh(geo, mat);
      this.scene.add(this.globe);
      this._applyEarthTextures();

      // 菲涅尔大气散射：边缘呈青蓝辉光，中心保持透明。
      const atmosphereMat = new THREE.ShaderMaterial({
        vertexShader: 'varying vec3 vNormal; void main(){ vNormal=normalize(normalMatrix*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
        fragmentShader: 'varying vec3 vNormal; void main(){ float glow=pow(max(0.0,0.76-dot(vNormal,vec3(0.0,0.0,1.0))),2.4); gl_FragColor=vec4(0.18,0.58,0.82,1.0)*glow*0.72; }',
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false
      });
      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(R * 1.065, this.quality === 'low' ? 48 : 80, this.quality === 'low' ? 32 : 56),
        atmosphereMat
      );
      this.halo = halo;
      this.scene.add(halo);

      // 高画质增加缓慢流动的半透明云层；流畅模式关闭。
      this.clouds = new THREE.Mesh(
        new THREE.SphereGeometry(R * 1.003, this.quality === 'low' ? 48 : 96, this.quality === 'low' ? 32 : 64),
        new THREE.MeshBasicMaterial({
          map: this._makeCloudTexture(), transparent: true, opacity: 0.24,
          depthWrite: false, blending: THREE.NormalBlending
        })
      );
      this.clouds.visible = this.quality !== 'low';
      this.scene.add(this.clouds);

      // 降低经纬网存在感，避免线框遮挡真实海陆轮廓。
      const pts = [];
      for (let lat = -60; lat <= 60; lat += 30) {
        for (let lon = -180; lon < 180; lon += 4) {
          pts.push(llToVec3(lat, lon, R * 1.001), llToVec3(lat, lon + 4, R * 1.001));
        }
      }
      for (let lon = -180; lon < 180; lon += 30) {
        for (let lat = -88; lat < 88; lat += 4) {
          pts.push(llToVec3(lat, lon, R * 1.001), llToVec3(lat + 4, lon, R * 1.001));
        }
      }
      const gridGeo = new THREE.BufferGeometry().setFromPoints(pts);
      this.grid = new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({
        color: 0x4c8aa4, transparent: true, opacity: 0.09, depthWrite: false
      }));
      this.scene.add(this.grid);

      const equator = [];
      for (let lon = -180; lon <= 180; lon += 2) equator.push(llToVec3(0, lon, R * 1.0015));
      this.scene.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(equator),
        new THREE.LineBasicMaterial({ color: 0x65c5d6, transparent: true, opacity: 0.12 })
      ));
    }

    _initStars() {
      const count = 1400;
      const pos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const r = 12 + Math.random() * 22;
        const t = Math.random() * Math.PI * 2;
        const p = Math.acos(2 * Math.random() - 1);
        pos[i * 3] = r * Math.sin(p) * Math.cos(t);
        pos[i * 3 + 1] = r * Math.cos(p);
        pos[i * 3 + 2] = r * Math.sin(p) * Math.sin(t);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.stars = new THREE.Points(g, new THREE.PointsMaterial({
        color: 0xbfe4ff, size: 0.075, transparent: true, opacity: 0.68,
        sizeAttenuation: true, depthWrite: false, fog: false
      }));
      this.stars.visible = this.quality !== 'low';
      this.scene.add(this.stars);
    }

    _initGroups() {
      this.countryGroup = new THREE.Group();
      this.baseGroup = new THREE.Group();
      this.territoryGroup = new THREE.Group();
      this.routeGroup = new THREE.Group();
      this.nodeGroup = new THREE.Group();
      this.siteGroup = new THREE.Group();
      this.featureGroup = new THREE.Group();
      this.battleGroup = new THREE.Group();
      this.battlePlanGroup = new THREE.Group();
      this.markerGroup = new THREE.Group();
      this.compareGroup = new THREE.Group();
      this.scene.add(this.countryGroup, this.baseGroup, this.territoryGroup,
        this.routeGroup, this.nodeGroup, this.siteGroup, this.featureGroup, this.battleGroup, this.battlePlanGroup, this.markerGroup, this.compareGroup);
      this._routeCurves = [];
    }

    /* ------------------------------------------------------------ 数据入口 */
    setSceneData(data) {
      this.data = data || this.data;
      this._buildBaseRivers();
      this._buildCountries();
      this._buildNodes();
      this._buildRoutes();
      this.setYear(this.year);
    }

    setYear(year) {
      this.year = year;
      const dyn = this.data.dynasties.find(d => year >= d.start_year && year <= d.end_year);
      if (dyn) {
        if (!this.current || this.current.id !== dyn.id) {
          this.current = dyn;
          this._transitionTerritory(dyn);
          this._buildCapital(dyn);
          this._buildSites(dyn);
          this._buildFeatures(dyn);
          this._buildBattles(dyn);
        }
      } else {
        this._clearTerritory();
        this._clearSites();
        this._clearFeatures();
        this._clearBattles();
        this.current = null;
      }
      return dyn || null;
    }

    focusDynasty(id) {
      const d = this.data.dynasties.find(x => x.id === id);
      if (!d) return;
      this.setYear(d.map_year === undefined ? Math.round((d.start_year + d.end_year) / 2) : d.map_year);
      if (this.opts.onYearChange) this.opts.onYearChange(this.year, d);
      this.flyTo(d.label[0], d.label[1], 2.7);
    }

    /* ------------------------------------------------------------ 世界轮廓 */
    _buildCountries() {
      while (this.countryGroup.children.length) {
        const c = this.countryGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      // 50m 国界合并为单次绘制；陆地填充已在地球纹理中完成。
      const pts = [];
      this._countryBounds = new Map();
      (global.WORLD_COUNTRIES || []).forEach(c => {
        const bounds = [90, 180, -90, -180];
        (c.rings || []).forEach(ring => {
          if (!ring || ring.length < 2) return;
          ring.forEach(pt => {
            bounds[0] = Math.min(bounds[0], pt[0]); bounds[1] = Math.min(bounds[1], pt[1]);
            bounds[2] = Math.max(bounds[2], pt[0]); bounds[3] = Math.max(bounds[3], pt[1]);
          });
          for (let i = 0; i < ring.length - 1; i++) {
            if (Math.abs(ring[i][1] - ring[i + 1][1]) > 180) continue;
            pts.push(llToVec3(ring[i][0], ring[i][1], R * 1.0018),
              llToVec3(ring[i + 1][0], ring[i + 1][1], R * 1.0018));
          }
        });
        this._countryBounds.set(c, bounds);
      });
      const lines = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: 0x82b4b9, transparent: true, opacity: 0.19, depthWrite: false })
      );
      lines.renderOrder = 1;
      this.countryGroup.add(lines);
    }

    /* ------------------------------------------------------------ 底图江河 */
    _buildBaseRivers() {
      while (this.baseGroup.children.length) {
        const c = this.baseGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      const rivers = [
        { name: '黄河', color: '#c9a227', path: [[36.0, 96.0], [38.0, 101.0], [39.5, 106.0], [37.5, 110.5], [35.5, 113.5], [37.0, 118.0], [37.8, 119.2]] },
        { name: '长江', color: '#49c6d6', path: [[32.5, 97.0], [31.5, 101.5], [30.5, 104.5], [30.5, 108.0], [30.0, 111.5], [29.5, 115.0], [31.0, 118.5], [31.4, 121.5]] }
      ];
      const lift = R * 1.003;
      rivers.forEach(r => {
        const pts = r.path.map(p => llToVec3(p[0], p[1], lift));
        if (pts.length < 2) return;
        const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);
        const geo = new THREE.TubeGeometry(curve, Math.max(40, pts.length * 16), 0.0028, 6, false);
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
          color: new THREE.Color(r.color), transparent: true, opacity: 0.35
        }));
        this.baseGroup.add(mesh);
      });
    }

    /* ------------------------------------------------------------ 疆域 */
    _clearTerritory() {
      while (this.territoryGroup.children.length) {
        const c = this.territoryGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
    }

    _disposeGroup(group) {
      if (!group) return;
      group.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach(m => m.dispose());
        }
      });
      if (group.parent) group.parent.remove(group);
    }

    _transitionTerritory(dyn) {
      const old = this.territoryGroup;
      if (old && old.children.length) {
        old.traverse(obj => {
          if (obj.material) obj.userData.fadeOpacity = obj.material.opacity;
        });
        this._territoryFading.push({ group: old, startedAt: performance.now() });
      }
      this.territoryGroup = new THREE.Group();
      this.scene.add(this.territoryGroup);
      this._buildTerritory(dyn);
    }

    _buildTerritory(dyn) {
      this._clearTerritory();
      const ringsIn = [dyn.polygon].concat(dyn.islands || [])
        .filter(poly => poly && poly.length >= 3);
      if (!ringsIn.length) return;

      const lift = R * 1.004;
      const color = new THREE.Color(dyn.color || '#e8b84b');
      const project = v => v.clone().normalize().multiplyScalar(lift);
      const verts = [];
      const subdivide = (a, b, c, depth, out) => {
        if (depth === 0) {
          out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
          return;
        }
        const ab = project(a.clone().add(b));
        const bc = project(b.clone().add(c));
        const ca = project(c.clone().add(a));
        subdivide(a, ab, ca, depth - 1, out);
        subdivide(ab, b, bc, depth - 1, out);
        subdivide(ca, bc, c, depth - 1, out);
        subdivide(ab, bc, ca, depth - 1, out);
      };

      this._territoryLines = [];
      ringsIn.forEach(sourcePoly => {
        const poly = densifyRing(sourcePoly, 0.55);
        const ring = poly.map(pt => llToVec3(pt[0], pt[1], lift));
        // earcut 三角化正确处理凹多边形，再细分贴回球面
        const contour = poly.map(pt => new THREE.Vector2(pt[1], pt[0]));
        let tris = [];
        try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { tris = []; }
        if (!tris.length) {
          for (let i = 1; i < ring.length - 1; i++) tris.push([0, i, i + 1]);
        }
        tris.forEach(t => subdivide(ring[t[0]], ring[t[1]], ring[t[2]], 2, verts));

        const closed = ring.concat([ring[0]]);
        const curvePath = new THREE.CurvePath();
        for (let i = 0; i < closed.length - 1; i++) curvePath.add(new THREE.LineCurve3(closed[i], closed[i + 1]));
        const lineMat = new THREE.MeshBasicMaterial({
          color: color, transparent: true, opacity: 0.92, depthWrite: false
        });
        const line = new THREE.Mesh(
          new THREE.TubeGeometry(curvePath, Math.min(720, Math.max(80, closed.length * 2)), 0.0036, 5, false),
          lineMat
        );
        line.renderOrder = 3;
        this.territoryGroup.add(line);
        this._territoryLines.push(line);
      });

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      geo.computeVertexNormals();

      const mat = new THREE.MeshBasicMaterial({
        color: color, transparent: true, opacity: 0.0,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.NormalBlending
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 1;
      this.territoryGroup.add(mesh);
      this._territoryMat = mat;
    }

    _buildCapital(dyn) {
      const old = this.markerGroup.getObjectByName('capital');
      if (old) {
        this.markerGroup.remove(old);
        if (old.geometry) old.geometry.dispose();
        if (old.material) old.material.dispose();
      }
      if (!dyn || !dyn.capital) return;
      const v = llToVec3(dyn.capital.lat, dyn.capital.lon, R * 1.012);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.014, 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xffd479 })
      );
      dot.position.copy(v);
      dot.name = 'capital';
      this.markerGroup.add(dot);
      this._addLabel({ text: dyn.capital.name, lat: dyn.capital.lat, lon: dyn.capital.lon, cls: 'capital', id: 'caplabel' });
    }

    /* ------------------------------------------------------------ 历史站点 */
    _clearSites() {
      while (this.siteGroup.children.length) {
        const c = this.siteGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      this._dropLabels(l => l.cls === 'site');
    }

    _buildSites(dyn) {
      this._clearSites();
      if (!dyn || !dyn.sites) return;
      (dyn.sites || []).forEach(s => {
        // 都城已由 capital 标记，跳过避免重复
        if (dyn.capital && s.name === dyn.capital.name) return;
        const v = llToVec3(s.lat, s.lon, R * 1.01);
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.009, 12, 10),
          new THREE.MeshBasicMaterial({ color: 0xff9d6b })
        );
        dot.position.copy(v);
        dot.userData.site = s;
        dot.name = 'site-' + s.name;
        this.siteGroup.add(dot);
        this._addLabel({ text: s.name, lat: s.lat, lon: s.lon, cls: 'site' });
      });
    }

    /* ------------------------------------------------------------ 朝代专题线图层 */
    _clearFeatures() {
      if (!this.featureGroup) return;
      while (this.featureGroup.children.length) {
        const c = this.featureGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
    }

    _buildFeatures(dyn) {
      this._clearFeatures();
      (dyn.features || []).forEach(feature => {
        if (!feature.path || feature.path.length < 2) return;
        const pts = feature.path.map(p => llToVec3(p[0], p[1], R * 1.011));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = feature.dashed === false ?
          new THREE.LineBasicMaterial({ color: feature.color || '#e8b84b', transparent: true, opacity: 0.88 }) :
          new THREE.LineDashedMaterial({ color: feature.color || '#e8b84b', transparent: true, opacity: 0.88, dashSize: 0.026, gapSize: 0.012 });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        line.renderOrder = 4;
        line.userData.feature = feature;
        this.featureGroup.add(line);

        // 中段点支持悬停说明，不额外生成密集文字标签。
        const mid = feature.path[Math.floor(feature.path.length / 2)];
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.0065, 8, 6),
          new THREE.MeshBasicMaterial({ color: feature.color || '#e8b84b', transparent: true, opacity: 0.8 })
        );
        dot.position.copy(llToVec3(mid[0], mid[1], R * 1.012));
        dot.userData.site = { name: feature.name, lat: mid[0], lon: mid[1], kind: feature.kind || '历史地理', desc: feature.desc || feature.name };
        this.featureGroup.add(dot);
      });
    }

    /* ------------------------------------------------------------ 重大战役图层 */
    _battleIcon(result) {
      this._battleIcons = this._battleIcons || {};
      if (this._battleIcons[result]) return this._battleIcons[result];
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext('2d');
      const ring = result === '胜' ? '#ffd27a' : result === '败' ? '#ff8585' : '#d4a6ff';
      const glow = ctx.createRadialGradient(64, 64, 8, 64, 64, 58);
      glow.addColorStop(0, 'rgba(92,20,28,.96)');
      glow.addColorStop(.72, 'rgba(56,12,20,.94)');
      glow.addColorStop(1, 'rgba(20,5,10,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, 128, 128);
      ctx.beginPath(); ctx.arc(64, 64, 48, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(55,12,20,.92)'; ctx.fill();
      ctx.lineWidth = 4; ctx.strokeStyle = ring; ctx.stroke();
      // 交叉战剑：刀身、护手、剑柄，比抽象方块更易识别。
      [-1, 1].forEach(dir => {
        ctx.save(); ctx.translate(64, 64); ctx.rotate(dir * Math.PI / 4);
        ctx.beginPath(); ctx.moveTo(0, -36); ctx.lineTo(6, -24); ctx.lineTo(5, 14);
        ctx.lineTo(-5, 14); ctx.lineTo(-6, -24); ctx.closePath();
        ctx.fillStyle = '#fff1d0'; ctx.fill();
        ctx.strokeStyle = '#7e3a32'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = ring; ctx.fillRect(-13, 13, 26, 5);
        ctx.fillStyle = '#e6b76d'; ctx.fillRect(-3, 18, 6, 15);
        ctx.beginPath(); ctx.arc(0, 36, 4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      });
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      this._battleIcons[result] = texture;
      return texture;
    }

    _clearBattles() {
      if (!this.battleGroup) return;
      while (this.battleGroup.children.length) {
        const c = this.battleGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      this._dropLabels(l => l.cls === 'battle');
      this.clearBattlePlan();
    }

    _buildBattles(dyn) {
      this._clearBattles();
      if (!dyn) return;
      const list = (this.data.battles || []).filter(b => b.dynasty_id === dyn.id);
      list.forEach(b => {
        const v = llToVec3(b.lat, b.lon, R * 1.015);
        const mark = new THREE.Sprite(new THREE.SpriteMaterial({
          map: this._battleIcon(b.result), transparent: true, depthWrite: false, depthTest: true
        }));
        mark.position.copy(v);
        mark.scale.set(0.078, 0.078, 1);
        mark.userData.battle = b;
        mark.name = 'battle-' + b.id;
        this.battleGroup.add(mark);

        const pulse = new THREE.Mesh(
          new THREE.RingGeometry(0.018, 0.023, 32),
          new THREE.MeshBasicMaterial({ color: b.result === '胜' ? 0xffd27a : b.result === '败' ? 0xff6b6b : 0xd4a6ff,
            transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false })
        );
        pulse.position.copy(llToVec3(b.lat, b.lon, R * 1.013));
        pulse.lookAt(pulse.position.clone().multiplyScalar(2));
        pulse.userData.battle = b;
        pulse.userData.battlePulse = true;
        this.battleGroup.add(pulse);
        this._addLabel({ text: b.name, lat: b.lat, lon: b.lon, cls: 'battle' });
      });
      this.battleGroup.visible = this.battlesOn !== false;
      if (this.battlesOn === false) {
        this.labels.filter(l => l.cls === 'battle').forEach(l => { l.el.style.display = 'none'; });
      }
      this._applyModeVisibility();
    }

    clearBattlePlan() {
      this.battlePlanOn = false;
      if (!this.battlePlanGroup) return;
      while (this.battlePlanGroup.children.length) {
        const c = this.battlePlanGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      this.battlePlanGroup.visible = false;
    }

    showBattlePlan(battle) {
      this.battlesOn = true;
      this.setMapMode('battle');
      this.clearBattlePlan();
      const colors = { attack: 0xffcf72, opponent: 0xff6b6b, retreat: 0xa7b5ff, defense: 0x66dfc2, supply: 0x49c6d6 };
      (battle.routes || []).forEach(route => {
        if (!route.path || route.path.length < 2) return;
        const points = route.path.map(p => llToVec3(p[0], p[1], R * 1.018));
        const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.35);
        const color = colors[route.kind] || colors.attack;
        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(curve, Math.max(36, points.length * 18), 0.0038, 6, false),
          new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.9, depthWrite: false })
        );
        tube.userData.battleRoute = route;
        this.battlePlanGroup.add(tube);
        const end = curve.getPointAt(1), tangent = curve.getTangentAt(1).normalize();
        const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.012, 0.035, 10),
          new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.95, depthWrite: false }));
        arrow.position.copy(end);
        arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
        arrow.userData.battleRoute = route;
        this.battlePlanGroup.add(arrow);
      });
      this.battlePlanOn = true;
      this.battlePlanGroup.visible = true;
      this._applyModeVisibility();
    }

    focusBattle(battle) {
      this.battlesOn = true;
      this.setMapMode('battle');
      const dyn = (this.data.dynasties || []).find(d => d.id === battle.dynasty_id);
      if (dyn) {
        this.setYear(dyn.map_year === undefined ? battle.year : dyn.map_year);
        if (this.opts.onYearChange) this.opts.onYearChange(this.year, dyn);
      }
      this.flyTo(battle.lat, battle.lon, 2.05);
      this.setUserMarker(battle.lat, battle.lon, battle.name, 'battle');
      this.showBattlePlan(battle);
    }

    showBattles(on) {
      this.battlesOn = on;
      this._applyModeVisibility();
    }

    _fmtBattleYear(y) {
      return y < 0 ? '公元前' + (-y) + '年' : '公元' + y + '年';
    }

    /* ------------------------------------------------------------ 丝路 */
    _buildRoutes() {
      while (this.routeGroup.children.length) {
        const c = this.routeGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      this._routeCurves = [];
      this._pulses = [];

      Object.keys(this.data.routes || {}).forEach(key => {
        const route = this.data.routes[key];
        // 沿球面大圆逐段细分（约每 2° 一个采样点），避免长跨段曲线沉入球体内部造成路线"中断"
        const raw = route.path || [];
        if (raw.length < 2) return;
        const pts = [llToVec3(raw[0][0], raw[0][1], R * 1.008)];
        for (let i = 1; i < raw.length; i++) {
          const a = llToVec3(raw[i - 1][0], raw[i - 1][1], 1);
          const b = llToVec3(raw[i][0], raw[i][1], 1);
          const steps = Math.max(2, Math.ceil(a.angleTo(b) / (2 * DEG)));
          for (let s = 1; s <= steps; s++) {
            pts.push(a.clone().lerp(b, s / steps).normalize().multiplyScalar(R * 1.008));
          }
        }
        const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.4);
        const color = new THREE.Color(route.color);
        const glow = new THREE.Mesh(
          new THREE.TubeGeometry(curve, Math.max(80, pts.length * 18), 0.010, 8, false),
          new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.2,
            blending: THREE.AdditiveBlending, depthWrite: false })
        );
        glow.name = 'route-glow-' + key;
        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(curve, Math.max(80, pts.length * 18), 0.0038, 7, false),
          new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.98, depthWrite: false })
        );
        tube.name = 'route-' + key;
        this.routeGroup.add(glow, tube);
        this._routeCurves.push({ key: key, curve: curve, mesh: tube, glow: glow });

        for (let i = 0; i < 4; i++) {
          const dot = new THREE.Mesh(
            new THREE.SphereGeometry(key === 'land' ? 0.0105 : 0.009, 10, 8),
            new THREE.MeshBasicMaterial({ color: key === 'land' ? 0xffe3a0 : 0xa8f2ff,
              transparent: true, opacity: 0.95, depthWrite: false })
          );
          this.routeGroup.add(dot);
          this._pulses.push({ mesh: dot, curve: curve, offset: i * 0.25, key: key });
        }
      });
      this.setRouteProgress(this.routeProgress || { land: 1, sea: 1 });
    }

    setJourneyMode(active, journey) {
      this.journeyActive = !!active;
      if (journey) this.journeyCompleted = new Set(journey.completed_node_ids || []);
      if (!this.journeyCompleted) this.journeyCompleted = new Set();
      const progress = active ? (journey && journey.route_progress) : { land: 1, sea: 1 };
      this.setRouteProgress(progress || { land: 0, sea: 0 });
      if (this.nodeGroup) this.nodeGroup.children.forEach(obj => {
        const node = obj.userData.node;
        if (!node) { obj.visible = false; return; }
        const done = this.journeyCompleted.has(node.id);
        const activeDone = this.journeyActive && done;
        obj.visible = !this.journeyActive || done;
        obj.userData.completed = activeDone;
        if (obj.userData.nodeHalo) {
          obj.material.opacity = activeDone ? 0.72 : 0.26;
          obj.scale.setScalar(activeDone ? 1.25 : 1);
        } else {
          obj.scale.setScalar(activeDone ? 1.18 : 1);
        }
      });
      this.labels.filter(l => l.nodeId).forEach(l => {
        const done = this.journeyCompleted.has(l.nodeId);
        const activeDone = this.journeyActive && done;
        l.el.style.display = this.journeyActive && !done ? 'none' : '';
        l.el.classList.toggle('unlocked', activeDone);
      });
      this._applyModeVisibility();
    }

    setRouteProgress(progress) {
      const next = progress || {};
      this.routeProgress = {
        land: Math.max(0, Math.min(1, Number(next.land) || 0)),
        sea: Math.max(0, Math.min(1, Number(next.sea) || 0))
      };
      (this._routeCurves || []).forEach(rc => {
        const value = this.routeProgress[rc.key] ?? 1;
        rc.progress = value;
        rc.mesh.visible = value > 0.0001;
        if (rc.glow) rc.glow.visible = value > 0.0001;
        if (value <= 0.0001) return;
        if (!rc.samples) rc.samples = rc.curve.getSpacedPoints(480);
        const count = Math.max(2, Math.ceil(value * 480) + 1);
        const curve = value >= 0.999 ? rc.curve : new THREE.CatmullRomCurve3(
          rc.samples.slice(0, count), false, 'centripetal');
        const old = rc.mesh.geometry;
        rc.mesh.geometry = new THREE.TubeGeometry(curve,
          Math.max(8, Math.ceil(value * 360)), 0.0038, 7, false);
        old.dispose();
        if (rc.glow) {
          const oldGlow = rc.glow.geometry;
          rc.glow.geometry = new THREE.TubeGeometry(curve,
            Math.max(8, Math.ceil(value * 360)), 0.010, 8, false);
          oldGlow.dispose();
        }
      });
    }

    _buildNodes() {
      while (this.nodeGroup.children.length) {
        const c = this.nodeGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      this.labels = this.labels.filter(l => l.keep);
      (this.data.nodes || []).forEach(node => {
        const color = node.route === 'land' ? 0xe8b84b : 0x49c6d6;
        const v = llToVec3(node.lat, node.lon, R * 1.012);
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.0115, 14, 10),
          new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.98, depthWrite: false })
        );
        dot.position.copy(v);
        dot.userData.node = node;
        dot.name = 'node-' + node.id;
        this.nodeGroup.add(dot);
        const halo = new THREE.Mesh(
          new THREE.RingGeometry(0.016, 0.022, 32),
          new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.26,
            side: THREE.DoubleSide, depthWrite: false })
        );
        halo.position.copy(llToVec3(node.lat, node.lon, R * 1.010));
        halo.lookAt(0, 0, 0);
        halo.userData.node = node;
        halo.userData.nodeHalo = true;
        halo.name = 'node-halo-' + node.id;
        this.nodeGroup.add(halo);
        this._addLabel({ text: node.name, lat: node.lat, lon: node.lon,
          cls: 'node ' + (node.route === 'land' ? 'land' : 'sea'),
          id: 'nodelabel-' + node.id, nodeId: node.id });
      });
    }

    /* ------------------------------------------------------------ 交互 */
    _bindEvents() {
      const dom = this.renderer.domElement;
      const pointers = new Map();
      let down = null;
      let pinchDistance = 0;

      dom.addEventListener('pointerdown', e => {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        down = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, t: performance.now() };
        if (pointers.size === 2) {
          const p = Array.from(pointers.values());
          pinchDistance = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
          down = null;
        }
        dom.setPointerCapture(e.pointerId);
      });

      dom.addEventListener('pointermove', e => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.size === 2) {
          const p = Array.from(pointers.values());
          const distance = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
          if (pinchDistance > 0 && distance > 0) {
            this.camTarget.r = Math.max(1.55, Math.min(5.6, this.camTarget.r * pinchDistance / distance));
          }
          pinchDistance = distance;
          this.idleAt = performance.now();
          return;
        }
        if (!down) {
          if (e.pointerType !== 'touch' && performance.now() - this._lastHoverAt > 45) {
            this._lastHoverAt = performance.now();
            this._hoverPick(e);
          }
          return;
        }
        const dx = e.clientX - down.x;
        const dy = e.clientY - down.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) {
          this.camTarget.theta -= dx * 0.005;
          this.camTarget.phi = Math.max(12 * DEG, Math.min(168 * DEG, this.camTarget.phi - dy * 0.005));
          down.x = e.clientX;
          down.y = e.clientY;
          this.idleAt = performance.now();
        }
      });

      const release = e => {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinchDistance = 0;
        if (!down) return;
        const moved = Math.abs(e.clientX - down.startX) + Math.abs(e.clientY - down.startY);
        const dt = performance.now() - down.t;
        down = null;
        if (moved < 10 && dt < 600) this._pick(e);
      };
      dom.addEventListener('pointerup', release);
      dom.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); down = null; pinchDistance = 0; });
      dom.addEventListener('pointerleave', () => { this._hideTip(); this._setHoverMesh(null); });

      dom.addEventListener('wheel', e => {
        e.preventDefault();
        this.camTarget.r = Math.max(1.55, Math.min(5.6, this.camTarget.r + e.deltaY * 0.0016));
        this.idleAt = performance.now();
      }, { passive: false });
    }

    _setPointer(e) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointer, this.camera);
    }

    _setHoverMesh(mesh) {
      if (this._hoverMesh === mesh) return;
      if (this._hoverMesh) {
        if (this._hoverMesh.userData.baseScale) this._hoverMesh.scale.copy(this._hoverMesh.userData.baseScale);
        else this._hoverMesh.scale.set(1, 1, 1);
        if (this._hoverMesh.material && this._hoverMesh.userData.baseColor !== undefined) {
          this._hoverMesh.material.color.setHex(this._hoverMesh.userData.baseColor);
        }
      }
      this._hoverMesh = mesh || null;
      if (mesh) {
        if (!mesh.userData.baseScale) mesh.userData.baseScale = mesh.scale.clone();
        if (mesh.userData.baseColor === undefined && mesh.material && mesh.material.color) mesh.userData.baseColor = mesh.material.color.getHex();
        mesh.scale.copy(mesh.userData.baseScale).multiplyScalar(1.45);
        if (mesh.material && mesh.material.color && !mesh.isSprite) mesh.material.color.setHex(0xffd479);
      }
    }

    _nearestMarker(e, maxPx) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const camDir = this.camera.position.clone().normalize();
      let best = null, bestDist = maxPx || 24;
      [this.siteGroup, this.nodeGroup, this.featureGroup, this.battleGroup].filter(Boolean).forEach(group => {
        if (!group.visible) return;
        group.children.forEach(obj => {
          const world = obj.position.clone();
          if (world.clone().normalize().dot(camDir) <= 0.12 || obj.visible === false) return;
          const p = world.project(this.camera);
          const x = rect.left + (p.x * 0.5 + 0.5) * rect.width;
          const y = rect.top + (-p.y * 0.5 + 0.5) * rect.height;
          const dist = Math.hypot(e.clientX - x, e.clientY - y);
          if (dist < bestDist) { best = obj; bestDist = dist; }
        });
      });
      return best;
    }

    _hoverPick(e) {
      this._setPointer(e);
      // 战役标记优先，其次站点 / 节点，最后国家轮廓
      const battleHit = this.battleGroup && this.battleGroup.visible ?
        this.raycaster.intersectObjects(this.battleGroup.children, false)[0] : null;
      if (battleHit && battleHit.object.userData.battle) {
        const b = battleHit.object.userData.battle;
        this._setHoverMesh(battleHit.object);
        this._showTip(e, '⚔ ' + b.name, '重大战役 · ' + this._fmtBattleYear(b.year),
          b.sides + ' · ' + b.result + '（点击查看详情）');
        this._hoverCountry = null;
        return;
      }
      const siteHit = this.raycaster.intersectObjects(this.siteGroup.children.concat(this.featureGroup ? this.featureGroup.children : []), false)[0];
      if (siteHit && siteHit.object.userData.site) {
        const s = siteHit.object.userData.site;
        this._setHoverMesh(siteHit.object);
        this._showTip(e, s.name, s.kind, s.desc);
        this._hoverCountry = null;
        return;
      }
      const nodeHit = this.raycaster.intersectObjects(this.nodeGroup.children.filter(obj => obj.visible), false)[0];
      if (nodeHit && nodeHit.object.userData.node) {
        const n = nodeHit.object.userData.node;
        this._setHoverMesh(nodeHit.object);
        this._showTip(e, n.name, '丝路节点', n.hint);
        this._hoverCountry = null;
        return;
      }
      this._setHoverMesh(null);
      const hit = this.raycaster.intersectObject(this.globe, false)[0];
      if (!hit) { this._hideTip(); this._hoverCountry = null; return; }
      const ll = vec3ToLL(hit.point.clone().normalize());
      const country = (global.WORLD_COUNTRIES || []).find(c => {
        const b = this._countryBounds && this._countryBounds.get(c);
        return b && ll.lat >= b[0] && ll.lat <= b[2] && ll.lon >= b[1] && ll.lon <= b[3] && pointInCountry(ll.lat, ll.lon, c);
      });
      if (country) {
        if (this._hoverCountry !== country) this._showCountryOutline(country);
        this._hoverCountry = country;
        this._showTip(e, country.name, country.name === '中国台湾' ? '中国省级行政区' : '国家 / 地区', 'Natural Earth 50m 教学示意，非现行国界');
      } else {
        this._hoverCountry = null;
        this._hideTip();
      }
    }

    _pick(e) {
      this._setPointer(e);

      const battleHit = this.battleGroup && this.battleGroup.visible ?
        this.raycaster.intersectObjects(this.battleGroup.children, false)[0] : null;
      if (battleHit && battleHit.object.userData.battle) {
        const b = battleHit.object.userData.battle;
        this.setUserMarker(b.lat, b.lon, b.name, 'battle');
        if (this.opts.onPick) this.opts.onPick(b.lat, b.lon, b);
        return;
      }

      const siteHit = this.raycaster.intersectObjects(this.siteGroup.children.concat(this.featureGroup ? this.featureGroup.children : []), false)[0];
      if (siteHit && siteHit.object.userData.site) {
        const s = siteHit.object.userData.site;
        this.setUserMarker(s.lat, s.lon, s.name, 'battle');
        if (this.opts.onPick) this.opts.onPick(s.lat, s.lon, s);
        return;
      }

      const nodeHit = this.raycaster.intersectObjects(this.nodeGroup.children.filter(obj => obj.visible), false)[0];
      if (nodeHit && nodeHit.object.userData.node) {
        const n = nodeHit.object.userData.node;
        this.setUserMarker(n.lat, n.lon, n.name, 'silk');
        if (this.opts.onPick) this.opts.onPick(n.lat, n.lon, n);
        return;
      }

      // 小节点磁吸：触摸或鼠标点在节点附近时自动吸附，降低精确点击难度
      const nearby = this._nearestMarker(e, 24);
      if (nearby) {
        const data = nearby.userData.site || nearby.userData.node || nearby.userData.battle;
        const markerTheme = nearby.userData.battle || nearby.userData.site ? 'battle' : nearby.userData.node ? 'silk' : null;
        this.setUserMarker(data.lat, data.lon, data.name, markerTheme);
        if (this.opts.onPick) this.opts.onPick(data.lat, data.lon, data);
        return;
      }

      const hit = this.raycaster.intersectObject(this.globe, false)[0];
      if (!hit) return;
      const ll = vec3ToLL(hit.point.clone().normalize());
      this.setUserMarker(ll.lat, ll.lon, '我的落点');
      if (this.opts.onPick) this.opts.onPick(ll.lat, ll.lon, null);
    }

    /* ------------------------------------------------------------ 悬浮气泡 */
    _ensureTip() {
      if (this.tip) return this.tip;
      const el = document.createElement('div');
      el.className = 'map-tip';
      el.style.display = 'none';
      this.el.appendChild(el);
      this.tip = el;
      return el;
    }

    _clearCountryHover() {
      if (!this.countryHoverGroup) return;
      while (this.countryHoverGroup.children.length) {
        const c = this.countryHoverGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
      this.countryHoverGroup.visible = false;
    }

    _showCountryOutline(country) {
      this._clearCountryHover();
      if (!this.countryHoverGroup) {
        this.countryHoverGroup = new THREE.Group();
        this.countryHoverGroup.name = 'country-hover';
        this.scene.add(this.countryHoverGroup);
      }
      (country.rings || []).forEach(ring => {
        if (!ring || ring.length < 3) return;
        const points = ring.map(p => llToVec3(p[0], p[1], R * 1.004));
        points.push(points[0].clone());
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
          new THREE.LineBasicMaterial({ color: 0x8cecff, transparent: true, opacity: 0.92,
            depthWrite: false }));
        this.countryHoverGroup.add(line);
      });
      this.countryHoverGroup.visible = true;
    }

    _showTip(e, name, kind, desc) {
      if (kind !== '国家 / 地区' && kind !== '中国省级行政区') this._clearCountryHover();
      const tip = this._ensureTip();
      tip.innerHTML = `<div class="tip-kind">${kind || ''}</div><div class="tip-name">${name}</div>` +
        (desc ? `<div class="tip-desc">${desc}</div>` : '');
      const rect = this.el.getBoundingClientRect();
      tip.style.left = (e.clientX - rect.left + 14) + 'px';
      tip.style.top = (e.clientY - rect.top + 12) + 'px';
      tip.style.display = 'block';
    }

    _hideTip() {
      if (this.tip) this.tip.style.display = 'none';
      this._clearCountryHover();
    }

    setUserMarker(lat, lon, label, theme) {
      this.userMarkerTheme = theme || null;
      this.markerGroup.children.filter(c => c.name === 'user').forEach(old => {
        this.markerGroup.remove(old);
        old.geometry.dispose();
        old.material.dispose();
      });
      const v = llToVec3(lat, lon, R * 1.014);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.012, 0.026, 24),
        new THREE.MeshBasicMaterial({ color: 0x49c6d6, transparent: true, opacity: 0.95, side: THREE.DoubleSide })
      );
      ring.position.copy(v);
      ring.lookAt(0, 0, 0);
      ring.name = 'user';
      this.markerGroup.add(ring);

      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.008, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xa8f6ff })
      );
      dot.position.copy(v);
      dot.name = 'user';
      this.markerGroup.add(dot);

      this.userPick = { lat: lat, lon: lon, label: label || '我的落点' };
      this._addLabel({ text: label || '我的落点', lat: lat, lon: lon, cls: 'user', keep: true, id: 'userlabel' });
    }

    setTargetMarker(lat, lon, label, theme) {
      this.targetMarkerTheme = theme || null;
      this.markerGroup.children.filter(c => c.name === 'target').forEach(c => {
        this.markerGroup.remove(c);
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      });
      const v = llToVec3(lat, lon, R * 1.014);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.016, 0.032, 24),
        new THREE.MeshBasicMaterial({ color: 0x5fd39a, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
      );
      ring.position.copy(v);
      ring.lookAt(0, 0, 0);
      ring.name = 'target';
      this.markerGroup.add(ring);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.008, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xc8ffe3 })
      );
      dot.position.copy(v);
      dot.name = 'target';
      this.markerGroup.add(dot);
      this._addLabel({ text: label || '正确位置', lat: lat, lon: lon, cls: 'target', keep: true, id: 'targetlabel' });
    }

    clearTargetMarker() {
      this.targetMarkerTheme = null;
      this.markerGroup.children.filter(c => c.name === 'target').forEach(c => {
        this.markerGroup.remove(c);
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      });
      this.labels = this.labels.filter(l => {
        if (l.id === 'targetlabel') { l.el.remove(); return false; }
        return true;
      });
    }

    /** 测评场景题：只渲染轮廓，不暴露朝代 id / 名称 */
    showMysteryShape(polygon) {
      if (!polygon || polygon.length < 3) return;
      this._clearTerritory();
      this._clearSites();
      this.current = null;
      this._buildTerritory({ polygon: polygon, color: '#7fe3ef' });
      if (this._territoryMat) this._territoryMat.opacity = 0.2;
      const cap = this.markerGroup.getObjectByName('capital');
      if (cap) this.markerGroup.remove(cap);
      this._dropLabels(l => l.id === 'caplabel');
    }

    clearUserMarker() {
      ['user'].forEach(n => {
        this.markerGroup.children.filter(c => c.name === n).forEach(c => {
          this.markerGroup.remove(c);
          c.geometry.dispose();
          c.material.dispose();
        });
      });
      this.userPick = null;
      this.userMarkerTheme = null;
      this.labels = this.labels.filter(l => {
        if (l.id === 'userlabel') { l.el.remove(); return false; }
        return true;
      });
    }

    flyTo(lat, lon, radius) {
      this.camTarget.phi = Math.max(12 * DEG, Math.min(168 * DEG, (90 - lat) * DEG));
      // 经度按最短路径旋转，避免从 -75° 绕 360° 才到 288°
      const target = (lon + 180) * DEG;
      const delta = ((target - this.cam.theta + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      this.camTarget.theta = this.cam.theta + delta;
      this.camTarget.r = radius || 2.0;
      this.idleAt = performance.now();
    }

    resetView() {
      this.camTarget = { r: 2.72, phi: 56 * DEG, theta: -72 * DEG };
      this.idleAt = performance.now();
    }

    /* 战役 / 丝路双主题：同一底图、同一相机，只切换专题图层。 */
    setMapMode(mode) {
      const next = mode === 'silk' ? 'silk' : 'battle';
      const changed = this.mapMode !== next;
      this.mapMode = next;
      this._applyModeVisibility();
      if (changed && this.opts.onModeChange) this.opts.onModeChange(next);
    }

    _applyModeVisibility() {
      const battle = this.mapMode !== 'silk';
      const silk = !battle;
      if (this.routeGroup) this.routeGroup.visible = silk && this.routesOn;
      if (this.nodeGroup) this.nodeGroup.visible = silk && this.markersOn;
      if (this.siteGroup) this.siteGroup.visible = battle && this.markersOn;
      if (this.featureGroup) this.featureGroup.visible = battle && this.markersOn;
      if (this.battleGroup) this.battleGroup.visible = battle && this.battlesOn;
      if (this.battlePlanGroup) this.battlePlanGroup.visible = battle && this.battlesOn && this.battlePlanOn && this.battlePlanGroup.children.length > 0;
      const userVisible = !this.userMarkerTheme || this.userMarkerTheme === this.mapMode;
      const targetVisible = !this.targetMarkerTheme || this.targetMarkerTheme === this.mapMode;
      if (this.markerGroup) this.markerGroup.children.forEach(c => {
        if (c.name === 'user') c.visible = userVisible;
        else if (c.name === 'target') c.visible = targetVisible;
      });
      (this.labels || []).forEach(l => {
        if (l.cls === 'battle') l.el.style.display = battle && this.battlesOn ? '' : 'none';
        else if (l.cls === 'node') {
          const unlocked = !this.journeyActive || this.journeyCompleted.has(l.nodeId);
          l.el.style.display = silk && this.markersOn && unlocked ? '' : 'none';
        }
        else if (l.cls === 'site') l.el.style.display = battle && this.markersOn ? '' : 'none';
        else if (l.cls === 'user') l.el.style.display = userVisible ? '' : 'none';
        else if (l.cls === 'target') l.el.style.display = targetVisible ? '' : 'none';
      });
      this._hideTip();
      this._setHoverMesh(null);
    }

    showRoutes(on) {
      this.routesOn = on;
      this._applyModeVisibility();
    }

    showMarkers(on) {
      this.markersOn = on;
      this._applyModeVisibility();
    }

    setQuality(level) {
      this.quality = level === 'low' ? 'low' : 'high';
      localStorage.setItem('zj_scene_quality', this.quality);
      this.renderer.setPixelRatio(this.quality === 'low' ? 1 : Math.min(2, window.devicePixelRatio || 1));
      if (this.stars) this.stars.visible = this.quality !== 'low';
      if (this.clouds) this.clouds.visible = this.quality !== 'low';
      if (this.grid) this.grid.visible = this.quality !== 'low';
      const segments = this.quality === 'low' ? [64, 40] : [128, 80];
      const oldGeo = this.globe.geometry;
      this.globe.geometry = new THREE.SphereGeometry(R, segments[0], segments[1]);
      oldGeo.dispose();
      if (this.halo) {
        const oldHalo = this.halo.geometry;
        this.halo.geometry = new THREE.SphereGeometry(R * 1.065,
          this.quality === 'low' ? 48 : 80, this.quality === 'low' ? 32 : 56);
        oldHalo.dispose();
      }
      if (this.clouds) {
        const oldCloud = this.clouds.geometry;
        this.clouds.geometry = new THREE.SphereGeometry(R * 1.003,
          this.quality === 'low' ? 48 : 96, this.quality === 'low' ? 32 : 64);
        oldCloud.dispose();
      }
      this._applyEarthTextures();
      this._resize();
      this.drawFrame();
    }

    highlightTerritory(id) {
      this.focusDynasty(id);
      if (this._territoryMat) this._pulseUntil = performance.now() + 3200;
    }

    /* ------------------------------------------------------------ 朝代对比叠加 */
    _dynastyById(id) {
      return (this.data.dynasties || []).find(d => d.id === id) || null;
    }

    _compareOutline(dyn, color) {
      const rings = [dyn.polygon].concat(dyn.islands || []).filter(p => p && p.length >= 3);
      const group = new THREE.Group();
      const lift = R * 1.006;
      rings.forEach(sourceRing => {
        const ring = densifyRing(sourceRing, 0.55);
        const pts = ring.map(pt => llToVec3(pt[0], pt[1], lift));
        const line = new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: color, transparent: true, opacity: 0.85 })
        );
        group.add(line);
      });
      return group;
    }

    compareDynasties(idA, idB) {
      this.clearCompare();
      const a = this._dynastyById(idA);
      const b = this._dynastyById(idB);
      if (a) this.compareGroup.add(this._compareOutline(a, 0x3388ff));
      if (b) this.compareGroup.add(this._compareOutline(b, 0xff6633));
      return { a: a ? a.full_name : null, b: b ? b.full_name : null };
    }

    clearCompare() {
      while (this.compareGroup.children.length) {
        const c = this.compareGroup.children.pop();
        c.geometry && c.geometry.dispose();
        c.material && c.material.dispose();
      }
    }

    highlightRoute(key) {
      this.setMapMode('silk');
      this.showRoutes(true);
      this._routeCurves.forEach(rc => {
        const mesh = this.routeGroup.getObjectByName('route-' + rc.key);
        if (!mesh) return;
        mesh.material.opacity = rc.key === key ? 1.0 : 0.16;
        mesh.material.needsUpdate = true;
        if (rc.glow) rc.glow.material.opacity = rc.key === key ? 0.30 : 0.035;
      });
      if (this._territoryMat) this._pulseUntil = performance.now() + 2400;
    }

    /* ------------------------------------------------------------ 标签 */
    _dropLabels(pred) {
      this.labels = this.labels.filter(l => {
        if (pred(l)) { l.el.remove(); return false; }
        return true;
      });
    }

    _addLabel(cfg) {
      if (cfg.id) {
        this.labels = this.labels.filter(l => l.id !== cfg.id);
        const old = this.el.parentElement.querySelector('#labels [data-lid="' + cfg.id + '"]');
        if (old) old.remove();
      }
      const el = document.createElement('div');
      el.className = 'map-label ' + (cfg.cls || '');
      el.textContent = cfg.text;
      if (cfg.id) el.dataset.lid = cfg.id;
      const host = document.getElementById('labels') || this.el;
      host.appendChild(el);
      this.labels.push({ el: el, lat: cfg.lat, lon: cfg.lon, id: cfg.id, keep: cfg.keep, cls: cfg.cls, nodeId: cfg.nodeId || null });
    }

    _updateLabels() {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const v = new THREE.Vector3();
      this.labels.forEach(l => {
        if ((this.cam.r > 4.1 && !l.keep && l.cls !== 'capital') ||
            (this.quality === 'low' && this.cam.r > 2.9 && (l.cls === 'site' || l.cls === 'battle'))) {
          l.el.classList.remove('show');
          return;
        }
        v.copy(llToVec3(l.lat, l.lon, R * 1.01));
        const world = v.clone();
        // 判断是否被地球遮挡
        const camDir = this.camera.position.clone().normalize();
        const visible = world.clone().normalize().dot(camDir) > 0.12;
        v.project(this.camera);
        const x = (v.x * 0.5 + 0.5) * rect.width;
        const y = (-v.y * 0.5 + 0.5) * rect.height;
        l.el.style.left = x + 'px';
        l.el.style.top = y + 'px';
        l.el.classList.toggle('show', visible && v.z < 1);
      });

      // 屏幕空间标签避让：优先落点/目标，其后都城、战役、丝路节点和普通地标。
      const occupied = [];
      const priority = l => {
        const cls = l.cls || '';
        if (cls.includes('user') || cls.includes('target')) return 0;
        if (cls.includes('capital')) return 1;
        if (cls.includes('battle')) return 2;
        if (cls.includes('node')) return 3;
        return 4;
      };
      this.labels.filter(l => l.el.classList.contains('show') && l.el.style.display !== 'none')
        .sort((a, b) => priority(a) - priority(b)).forEach(l => {
          const x = parseFloat(l.el.style.left) || 0;
          const y = parseFloat(l.el.style.top) || 0;
          const w = l.el.offsetWidth || (l.el.textContent.length * 11 + 16);
          const h = l.el.offsetHeight || 20;
          const box = { left: x - w / 2 - 4, right: x + w / 2 + 4,
            top: y - h * 1.3 - 4, bottom: y + 4 };
          const hit = occupied.some(b => !(box.right < b.left || box.left > b.right ||
            box.bottom < b.top || box.top > b.bottom));
          if (hit) l.el.classList.remove('show');
          else occupied.push(box);
        });
    }

    /* ------------------------------------------------------------ 主循环 */
    _animate(now) {
      this._raf = requestAnimationFrame(this._animate);
      const minFrameMs = this.quality === 'low' ? 32 : 15;
      if (now - this._lastFrameAt < minFrameMs) return;
      this._lastFrameAt = now;
      this._renderFrame(now);
    }

    _renderFrame(now) {
      // 相机缓动
      const k = 0.09;
      this.cam.r += (this.camTarget.r - this.cam.r) * k;
      this.cam.phi += (this.camTarget.phi - this.cam.phi) * k;
      this.cam.theta += (this.camTarget.theta - this.cam.theta) * k;

      if (now - this.idleAt > 9000) this.cam.theta += 0.00035;

      const sp = Math.sin(this.cam.phi), cp = Math.cos(this.cam.phi);
      this.camera.position.set(
        -this.cam.r * sp * Math.cos(this.cam.theta),
        this.cam.r * cp,
        this.cam.r * sp * Math.sin(this.cam.theta)
      );
      this.camera.lookAt(0, 0, 0);

      // 朝代切换时旧疆域淡出、新疆域淡入，避免生硬跳变
      this._territoryFading = this._territoryFading.filter(item => {
        const t = Math.min(1, (now - item.startedAt) / 480);
        item.group.traverse(obj => {
          if (obj.material) obj.material.opacity = (obj.userData.fadeOpacity || 0.3) * (1 - t);
        });
        if (t >= 1) { this._disposeGroup(item.group); return false; }
        return true;
      });

      // 疆域淡入 + 高亮脉冲
      if (this._territoryMat) {
        let target = 0.30;
        if (now < this._pulseUntil) {
          target = 0.38 + 0.16 * Math.sin(now / 130);
        }
        this._territoryMat.opacity += (target - this._territoryMat.opacity) * 0.1;
        (this._territoryLines || []).forEach(line => {
          line.material.opacity = 0.65 + 0.3 * Math.sin(now / 420);
        });
      }

      // 丝路光点流动
      (this._pulses || []).forEach(p => {
        const t = ((now / 4200) + p.offset) % 1;
        const progress = this.routeProgress[p.key] ?? 1;
        p.mesh.visible = progress > 0 && t <= progress;
        const pt = p.curve.getPointAt(t);
        p.mesh.position.copy(pt);
      });

      // 已完成丝路节点保留呼吸光环；未解锁节点不参与渲染与拾取
      if (this.nodeGroup && this.nodeGroup.visible) {
        this.nodeGroup.children.forEach(c => {
          if (c.userData.nodeHalo && c.userData.completed && c.visible) {
            const wave = (Math.sin(now / 520 + c.position.x * 9) + 1) * 0.5;
            const scale = 1.18 + wave * 0.42;
            c.scale.set(scale, scale, scale);
            c.material.opacity = 0.72 - wave * 0.30;
          }
        });
      }

      // 战役光圈呼吸；战剑本体保持稳定，避免投屏闪烁
      if (this.battleGroup && this.battleGroup.visible) {
        this.battleGroup.children.forEach(c => {
          if (c.userData.battlePulse) {
            const wave = (Math.sin(now / 420 + c.position.x * 8) + 1) * 0.5;
            const s = 1 + wave * 0.65;
            c.scale.set(s, s, s);
            c.material.opacity = 0.58 * (1 - wave * 0.65);
          }
        });
      }

      // 用户标记呼吸
      this.markerGroup.children.forEach(c => {
        if (c.name === 'user' && c.geometry.type === 'RingGeometry') {
          const s = 1 + 0.18 * Math.sin(now / 260);
          c.scale.set(s, s, s);
        }
      });

      if (this.stars) this.stars.rotation.y += 0.00012;
      if (this.clouds && this.clouds.visible) this.clouds.rotation.y += 0.000025;

      this.renderer.render(this.scene, this.camera);
      this._updateLabels();
    }

    /* 对外：数据装载 / 切换后强制绘制一帧（后台标签页 rAF 被节流时兜底） */
    drawFrame() { this._renderFrame(performance.now()); }

    _resize() {
      const w = this.el.clientWidth || 800;
      const h = this.el.clientHeight || 600;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.renderer.domElement.style.width = '100%';
      this.renderer.domElement.style.height = '100%';
    }
  }

  global.HistoryGlobe = HistoryGlobe;
  global.LLtoVec3 = llToVec3;
})(window);
