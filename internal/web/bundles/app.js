window.ScriptBoardFullscreen = function (workbench, pane, button, cleanups) {
  if (!button) return { toggle() {}, exit() {} };
  let overlay = null, disposed = false;
  const active = () => overlay?.open || document.fullscreenElement === workbench;
  function sync() {
    const expanded = active();
    const wasExpanded = button.getAttribute("aria-pressed") === "true";
    const label = expanded ? button.dataset.exitLabel : button.dataset.enterLabel;
    workbench.toggleAttribute("data-fullscreen-active", expanded);
    button.setAttribute("aria-pressed", String(Boolean(expanded)));
    if (button.dataset.fullscreenText !== undefined) button.textContent = label;
    button.setAttribute("aria-label", label);
    button.title = label;
    if (wasExpanded && !expanded && !pane.hidden && !disposed) button.focus({ preventScroll: true });
  }
  function restoreOverlay() {
    overlay.before(workbench);
    overlay.remove();
    overlay = null;
    sync();
  }
  function exit() {
    if (overlay) {
      overlay.removeEventListener("close", restoreOverlay);
      overlay.close();
      restoreOverlay();
    }
    if (document.fullscreenElement === workbench) document.exitFullscreen().catch(() => {});
  }
  async function toggle() {
    if (active()) { exit(); return; }
    if (document.fullscreenEnabled && typeof workbench.requestFullscreen === "function") {
      button.disabled = true;
      try {
        await workbench.requestFullscreen();
        if (pane.hidden || disposed) exit();
        else sync();
        return;
      } catch {
        // Embedded monitors may need a viewport dialog instead of browser fullscreen.
      } finally {
        button.disabled = false;
        if (active() && !pane.hidden && !disposed) button.focus({ preventScroll: true });
      }
    }
    if (pane.hidden || disposed || !workbench.isConnected) return;
    overlay = document.createElement("dialog");
    overlay.className = "workspace-fullscreen-dialog";
    overlay.setAttribute("aria-label", button.dataset.enterLabel);
    overlay.addEventListener("close", restoreOverlay, { once: true });
    workbench.before(overlay);
    overlay.append(workbench);
    overlay.showModal();
    sync();
    button.focus({ preventScroll: true });
  }
  document.addEventListener("fullscreenchange", sync);
  sync();
  cleanups.push(() => {
    disposed = true;
    document.removeEventListener("fullscreenchange", sync);
    exit();
  });
  return { toggle, exit };
};

(() => {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const NS_ALL = "all";
  const UNKNOWN_HOST = "unmapped";
  const GRID_WIDTH = 920;
  const MAX_LANES = 24;
  const MAX_COLUMN_ITEMS = 42;
  const MESSAGE_KEYS = ["deployments", "statefulsets", "daemonsets", "cronjobs", "pods", "nodes", "services", "ingresses", "endpointslices", "replicasets", "jobs"];
  const shapes = { ingress: "globe", service: "network", workload: "package", pod: "box", node: "server", group: "box" };
  const stateOrder = { degraded: 0, progressing: 1, ready: 2 };
  const stateIcons = { ready: "circle-check", progressing: "timer", degraded: "triangle-alert" };
  const labels = {
    "zh-CN": {
      workloads: "工作负载", hostStage: "物理机 / Node", unmapped: "物理机未标记", ready: "就绪", progressing: "变更中", degraded: "需查看", notReady: "未就绪",
      empty: "无匹配资源", loading: "加载拓扑", failed: "无法加载拓扑", partial: "部分拓扑数据不可用", limited: "仅显示部分资源，请缩小筛选范围",
      summary: "概况", events: "事件", noEvents: "无事件", logs: "Pod 日志", node: "节点", physical: "物理机", pending: "待调度",
      controller: "控制器", status: "状态", namespace: "命名空间", restarts: "重启", containers: "容器", memory: "内存", role: "角色",
      related: "关联资源", ports: "端口", endpoints: "Pod 端点", outside: "其他端点", rules: "入口规则", endpointsUnavailable: "端点不可用",
    },
    en: {
      workloads: "Workloads", hostStage: "Physical hosts / Nodes", unmapped: "Unmapped physical host", ready: "Ready", progressing: "Progressing", degraded: "Needs attention", notReady: "Not ready",
      empty: "No matching resources", loading: "Loading topology", failed: "Unable to load topology", partial: "Some topology data is unavailable", limited: "Showing a subset of resources. Narrow your filters.",
      summary: "Overview", events: "Events", noEvents: "No events", logs: "Pod logs", node: "Node", physical: "Physical host", pending: "Unscheduled",
      controller: "Controller", status: "Status", namespace: "Namespace", restarts: "Restarts", containers: "Containers", memory: "Memory", role: "Role",
      related: "Related resources", ports: "Ports", endpoints: "Pod endpoints", outside: "Other endpoints", rules: "Ingress rules", endpointsUnavailable: "Endpoints unavailable",
    },
  };

  function element(tag, className, content) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (content !== undefined) result.textContent = content;
    return result;
  }

  function icon(name) {
    const result = element("span");
    result.dataset.lucide = name;
    result.setAttribute("aria-hidden", "true");
    return result;
  }

  function resourcesFrom(data) {
    const resources = new Map();
    const add = (type, values, identity, status, attributes) => {
      for (const value of values || []) {
        const id = type + ":" + identity(value);
        resources.set(id, {
          id, type, name: value.Name, namespace: value.Namespace || "", value,
          status: status(value), ...attributes(value),
        });
      }
    };
    const scopedName = value => value.Namespace + "/" + value.Name;
    add("workload", data.Workloads, value => value.Key, value => value.Status, value => ({ kind: value.Kind, pods: [] }));
    add("pod", data.Pods, scopedName, value => value.Status, value => ({
      kind: "Pod", workload: value.WorkloadKey ? "workload:" + value.WorkloadKey : "", node: value.Node ? "node:" + value.Node : "",
      services: [], reason: value.Reason,
    }));
    add("node", data.Nodes, value => value.Name, value => value.Ready ? "ready" : "degraded", value => ({
      kind: "Node", host: value.PhysicalHost ? "host:" + value.PhysicalHost : UNKNOWN_HOST, pods: [],
    }));
    const podsByUID = new Map();
    for (const resource of resources.values()) {
      if (resource.type !== "pod") continue;
      if (resource.value.UID) podsByUID.set(resource.value.UID, resource);
      resources.get(resource.workload)?.pods.push(resource.id);
      resources.get(resource.node)?.pods.push(resource.id);
    }
    add("service", data.Services, scopedName, () => "", value => ({
      kind: "Service", ingresses: [],
      pods: (value.Endpoints || []).map(endpoint => podsByUID.get(endpoint.PodUID)?.id).filter(Boolean),
      endpointReady: new Map((value.Endpoints || []).flatMap(endpoint => {
        const pod = podsByUID.get(endpoint.PodUID);
        return pod ? [[pod.id, endpoint.Ready !== false]] : [];
      })),
    }));
    add("ingress", data.Ingresses, scopedName, () => "", value => ({
      kind: "Ingress", services: [...new Set((value.Rules || []).map(rule => "service:" + value.Namespace + "/" + rule.Service))],
    }));
    for (const resource of resources.values()) {
      if (resource.type === "service") {
        resource.pods.forEach(pod => resources.get(pod)?.services.push(resource.id));
      }
      if (resource.type === "ingress") {
        resource.services.forEach(service => resources.get(service)?.ingresses.push(resource.id));
      }
    }
    return resources;
  }

  function relevantResources(resources, params) {
    const search = (params.get("query") || "").trim().toLowerCase();
    const status = params.get("status") || NS_ALL;
    const kind = params.get("kind") || NS_ALL;
    if (!search && status === NS_ALL && kind === NS_ALL) return [...resources.values()];

    const keep = new Set();
    const include = resource => {
      if (!resource) return;
      keep.add(resource.id);
      if (resource.type !== "pod") return;
      for (const id of [resource.workload, resource.node, ...resource.services]) keep.add(id);
      resource.services.forEach(id => resources.get(id)?.ingresses.forEach(ingress => keep.add(ingress)));
    };
    const statusMatch = item => status === NS_ALL || (status === "attention" ? item.status && item.status !== "ready" : item.status === status);
    const kindMatch = item => {
      if (kind === NS_ALL) return true;
      return item.kind === kind || resources.get(item.workload)?.kind === kind;
    };
    for (const resource of resources.values()) {
      const value = resource.value;
      const texts = [resource.name, resource.namespace, resource.kind, resource.reason, value.Image, value.Node, value.Nodes,
        value.Type, value.PhysicalHost, value.Role, value.ExternalName,
        ...(value.Rules || []).flatMap(rule => [rule.Host, rule.Path, rule.Service])];
      if (!statusMatch(resource) || !kindMatch(resource) || !texts.some(text => String(text || "").toLowerCase().includes(search))) continue;
      include(resource);
      let pods = (resource.pods || []).map(id => resources.get(id));
      if (resource.type === "ingress") {
        pods = resource.services.flatMap(id => {
          const service = resources.get(id);
          if (!service) return [];
          keep.add(service.id);
          return service.pods.map(pod => resources.get(pod));
        });
      }
      const matchingPods = pods.filter(statusMatch);
      (matchingPods.length ? matchingPods : pods).forEach(include);
      if (resource.type === "service") resource.ingresses.forEach(id => keep.add(id));
    }
    return [...resources.values()].filter(resource => keep.has(resource.id));
  }

  function description(resource, words) {
    const value = resource.value;
    switch (resource.type) {
      case "workload": return value.Kind + " · " + value.Ready + "/" + value.Desired;
      case "pod": return value.Reason || (value.Node ? [value.Phase || "Pod", value.Ready].join(" · ") : words.pending);
      case "service": return [value.Type, value.Ports?.map(port => port.Port).slice(0, 2).join(", ")].filter(Boolean).join(" · ");
      case "ingress": return value.Rules?.[0]?.Host || value.Class || "Ingress";
      case "node": return [value.Role, value.Version].filter(Boolean).join(" · ") || "Node";
      default: return resource.meta;
    }
  }

  function graphLayout(items, placement, selected, expansions, byNamespace, words) {
    const byID = new Map(items.map(item => [item.id, item]));
    const columns = placement
      ? [[words.workloads, "package", 34, 196], ["Pod", "box", 328, 226], [words.hostStage, "server", 710, 168]]
      : [["Ingress", "globe", 30, 154], ["Service", "network", 225, 154], [words.workloads, "package", 424, 170], ["Pod", "box", 642, 242]];
    const positions = new Map();
    const edges = new Map();
    const podsShown = new Map();
    const hostGroups = [];
    const lanes = [];
    let truncated = false;
    let y = 73;
    const add = (item, column, top, height = 56) => {
      const [, , x, width] = columns[column];
      const position = { item, x, y: top, width, height };
      positions.set(item.id, position);
      return position;
    };
    const connect = (from, to, kind, lane = null) => {
      if (!positions.has(from) || !positions.has(to)) return;
      const key = [from, to, kind].join("|");
      if (!edges.has(key)) edges.set(key, { from, to, kind, lane });
    };
    const stack = (item, column, top) => {
      let offset = top;
      const [, , x] = columns[column];
      while ([...positions.values()].some(position => position.x === x && Math.abs(position.y - offset) < 66)) offset += 66;
      return add(item, column, offset);
    };
    const rank = (left, right) => left.namespace.localeCompare(right.namespace) ||
      (stateOrder[left.status] ?? 3) - (stateOrder[right.status] ?? 3) || left.name.localeCompare(right.name);
    const prioritize = (left, right) => Number(right.id === selected) - Number(left.id === selected);
    const keep = (list, limit) => {
      if (list.length > limit) truncated = true;
      return list.slice(0, limit);
    };

    const work = keep(items.filter(item => item.type === "workload").sort((a, b) =>
      prioritize(a, b) || Number(b.pods.includes(selected)) - Number(a.pods.includes(selected)) || rank(a, b)), MAX_LANES).sort(rank);
    let namespace = null;
    const nextLane = item => {
      if (byNamespace && namespace !== item.namespace) {
        namespace = item.namespace;
        lanes.push({ name: namespace, y });
        y += 29;
      }
    };
    for (const item of work) {
      nextLane(item);
      const pods = item.pods.map(id => byID.get(id)).filter(Boolean).sort((a, b) => prioritize(a, b) || rank(a, b));
      const inFocus = item.id === selected || pods.some(pod => pod.id === selected);
      const initial = inFocus ? 3 : pods[0]?.status === "degraded" ? 2 : 0;
      const expanded = Math.max(expansions.get(item.id) || 0, initial);
      const visiblePods = pods.length === 1 ? pods : pods.slice(0, expanded);
      const remaining = pods.slice(visiblePods.length);
      const rows = visiblePods.length + Number(Boolean(remaining.length));
      add(item, placement ? 0 : 2, y + (rows > 1 ? 28 : 0));
      for (const [index, pod] of visiblePods.entries()) {
        add(pod, placement ? 1 : 3, y + index * 64);
        podsShown.set(pod.id, pod.id);
      }
      if (remaining.length) {
        const group = {
          type: "group", id: "group:" + item.id, workload: item.id, expanded, kind: "Pod",
          name: remaining.length + " Pod", status: remaining.find(pod => pod.status === "degraded") ? "degraded" : remaining.find(pod => pod.status === "progressing") ? "progressing" : "ready",
          meta: remaining.filter(pod => pod.status === "ready").length + "/" + remaining.length + " " + words.ready,
        };
        add(group, placement ? 1 : 3, y + visiblePods.length * 64);
        remaining.forEach(pod => podsShown.set(pod.id, group.id));
      }
      pods.forEach(pod => connect(item.id, podsShown.get(pod.id), "owner"));
      y += Math.max(112, rows * 64 + 22);
    }
    const orphanPods = keep(items.filter(item => item.type === "pod" && !byID.has(item.workload)).sort(rank), MAX_LANES);
    for (const item of orphanPods) {
      nextLane(item);
      add(item, placement ? 1 : 3, y);
      podsShown.set(item.id, item.id);
      y += 67;
    }
    if (placement) {
      const groups = new Map();
      const nodes = items.filter(item => item.type === "node").sort((a, b) => prioritize(a, b) || Number(b.pods.some(id => podsShown.has(id))) - Number(a.pods.some(id => podsShown.has(id))) ||
        (a.host === UNKNOWN_HOST ? 1 : 0) - (b.host === UNKNOWN_HOST ? 1 : 0) || a.host.localeCompare(b.host) || a.name.localeCompare(b.name));
      for (const item of keep(nodes, MAX_COLUMN_ITEMS)) {
        if (!groups.has(item.host)) groups.set(item.host, []);
        groups.get(item.host).push(item);
      }
      let hostY = 63;
      for (const [host, members] of groups) {
        const height = 38 + members.length * 65;
        hostGroups.push({ host, y: hostY, height, count: members.length });
        for (const [index, node] of members.entries()) {
          add(node, 2, hostY + 31 + index * 65);
          node.pods.forEach(pod => connect(podsShown.get(pod), node.id, "schedule"));
        }
        hostY += height + 13;
      }
    } else {
      let serviceY = 73;
      const services = items.filter(item => item.type === "service").sort((a, b) => prioritize(a, b) ||
        Number(b.pods.some(id => podsShown.has(id))) - Number(a.pods.some(id => podsShown.has(id))) || rank(a, b));
      for (const item of keep(services, MAX_COLUMN_ITEMS)) {
        const targets = item.pods.filter(id => podsShown.has(id));
        const pod = byID.get(targets[0]);
        const anchor = positions.get(pod?.workload) || positions.get(podsShown.get(pod?.id));
        const position = stack(item, 1, anchor?.y ?? serviceY);
        if (!anchor) serviceY = position.y + 66;
        for (const id of targets) {
          const controller = positions.get(byID.get(id)?.workload);
          const target = positions.get(podsShown.get(id));
          connect(item.id, podsShown.get(id), "route", controller ? controller.y + controller.height + 12 : Math.max(position.y, target.y) + 69);
        }
      }
      let ingressY = 73;
      for (const item of keep(items.filter(item => item.type === "ingress").sort((a, b) => prioritize(a, b) || rank(a, b)), MAX_COLUMN_ITEMS)) {
        const services = item.services.filter(service => positions.has(service));
        const anchor = positions.get(services[0]);
        const position = stack(item, 0, anchor?.y ?? ingressY);
        if (!anchor) ingressY = position.y + 66;
        services.forEach(service => connect(item.id, service, "route"));
      }
    }
    const height = Math.max(440, ...[...positions.values()].map(item => item.y + item.height + 28), ...hostGroups.map(group => group.y + group.height + 18));
    return { positions, columns, edges: [...edges.values()], hostGroups, lanes, height, truncated };
  }

  function edgePath(from, to, lane) {
    const a = { x: from.x + from.width, y: from.y + from.height / 2 };
    const b = { x: to.x, y: to.y + to.height / 2 };
    if (lane === null) {
      const middle = (a.x + b.x) / 2;
      return ["M", a.x, a.y, "C", middle, a.y, middle, b.y, b.x, b.y].join(" ");
    }
    const left = a.x + 20, right = b.x - 17, direction = b.y < lane ? -1 : 1;
    return ["M", a.x, a.y, "H", left - 6, "Q", left, a.y, left, a.y + 6, "V", lane - 6, "Q", left, lane, left + 6, lane,
      "H", right - 6, "Q", right, lane, right, lane + direction * 6, "V", b.y - direction * 6, "Q", right, b.y, right + 6, b.y, "H", b.x].join(" ");
  }

  function highlightedEdges(graph, selected) {
    const focused = graph.positions.get(selected);
    if (!focused) return null;
    const direct = graph.edges.filter(edge => edge.from === selected || edge.to === selected);
    const pods = new Set(direct.flatMap(edge => [edge.from, edge.to]).filter(id => ["pod", "group"].includes(graph.positions.get(id)?.item.type)));
    const services = new Set(graph.edges.filter(edge => edge.kind === "route" && pods.has(edge.to)).map(edge => edge.from));
    return new Set(graph.edges.filter(edge => direct.includes(edge) || pods.has(edge.from) || pods.has(edge.to) || edge.kind === "route" && services.has(edge.to)));
  }
  function setup(root, { renderIcons, openWorkload, showResource, closeDetails, cleanups, locale }) {
    const pane = root.querySelector("[data-kubernetes-topology-pane]");
    if (!pane) return null;
    const canvas = pane.querySelector("[data-kubernetes-canvas]");
    const scene = pane.querySelector("[data-kubernetes-scene]");
    const message = pane.querySelector("[data-kubernetes-topology-message]");
    const zoomValue = pane.querySelector("[data-kubernetes-zoom-value]");
    const fullscreenButton = pane.querySelector("[data-kubernetes-fullscreen]");
    const fullscreen = window.ScriptBoardFullscreen(pane.closest("[data-kubernetes-workbench]"), pane, fullscreenButton, cleanups);
    const words = labels[locale] || labels.en;
    const expanded = new Map();
    const camera = { x: 0, y: 0, zoom: 1, fit: "initial", height: 440 };
    let resources = new Map(), errors = {}, selected = "", focusTrigger = null;
    let loadedScope = "", snapshotRequest = null, eventRequest = null;
    let connection = root.dataset.kubernetesConnection, cameraScope = "";
    let drag = null, suppressClick = false;
    const mode = () => root.dataset.kubernetesTopologyMode;
    const hostLabel = key => key === UNKNOWN_HOST ? words.unmapped : key.slice(5);
    const params = () => new URLSearchParams(location.search);

    function drawCamera() {
      scene.style.transform = "translate(" + camera.x + "px," + camera.y + "px) scale(" + camera.zoom + ")";
      zoomValue.value = Math.round(camera.zoom * 100) + "%";
    }

    function fitScene(initial = false) {
      if (!canvas.clientWidth) return;
      const scale = Math.min(1.15, (canvas.clientWidth - 12) / GRID_WIDTH, (canvas.clientHeight - 12) / camera.height);
      camera.zoom = initial ? Math.max(canvas.clientWidth < 540 ? .6 : .72, scale) : scale;
      camera.x = initial && canvas.clientWidth < GRID_WIDTH * camera.zoom
        ? Math.min(0, canvas.clientWidth - GRID_WIDTH * camera.zoom)
        : (canvas.clientWidth - GRID_WIDTH * camera.zoom) / 2;
      camera.y = Math.max(5, (canvas.clientHeight - camera.height * camera.zoom) * .24);
      camera.fit = initial ? "initial" : "all";
      drawCamera();
    }

    function zoom(factor, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
      const next = Math.min(2.35, Math.max(.18, camera.zoom * factor));
      const ratio = next / camera.zoom;
      camera.x = x - (x - camera.x) * ratio;
      camera.y = y - (y - camera.y) * ratio;
      camera.zoom = next;
      camera.fit = false;
      drawCamera();
    }

    function draw(reset = false) {
      if (pane.hidden) return;
      const query = params();
      const placement = mode() === "placement";
      const graph = graphLayout(relevantResources(resources, query), placement, selected, expanded,
        (!query.has("namespace") || query.get("namespace") === NS_ALL) && new Set([...resources.values()].map(item => item.namespace).filter(Boolean)).size > 1, words);
      const active = document.activeElement;
      const focused = scene.contains(active) && [active.dataset.kubernetesResource, active.dataset.kubernetesGroup, active.dataset.kubernetesFocusHost].find(Boolean);
      scene.replaceChildren();
      const notices = [];
      if (!graph.positions.size) notices.push(words.empty);
      if (MESSAGE_KEYS.some(key => errors[key])) notices.push(words.partial);
      if (graph.truncated) notices.push(words.limited);
      message.textContent = notices.join(" · ");
      camera.height = graph.height;
      scene.style.width = GRID_WIDTH + "px";
      scene.style.height = graph.height + "px";
      pane.querySelector("[data-kubernetes-legend-route]").hidden = placement;
      pane.querySelector("[data-kubernetes-legend-placement]").hidden = !placement;
      for (const [index, [name, glyph, x]] of graph.columns.entries()) {
        const title = element("div", "kubernetes-graph-column");
        title.append(icon(glyph), name);
        Object.assign(title.style, { left: x + "px", top: "22px" });
        scene.append(title);
        if (index) {
          const divider = element("div", "kubernetes-graph-divider");
          Object.assign(divider.style, { left: (x - 24) + "px", height: (graph.height - 64) + "px" });
          scene.append(divider);
        }
      }
      for (const lane of graph.lanes) {
        const label = element("div", "kubernetes-graph-namespace", lane.name);
        label.style.top = (lane.y - 7) + "px";
        scene.append(label);
      }
      for (const group of graph.hostGroups) {
        const frame = element("div", "kubernetes-graph-host");
        frame.toggleAttribute("data-unmapped", group.host === UNKNOWN_HOST);
        Object.assign(frame.style, { top: group.y + "px", height: group.height + "px" });
        const button = element("button");
        button.type = "button";
        button.dataset.kubernetesFocusHost = group.host;
        button.setAttribute("aria-pressed", String(query.get("host") === group.host));
        button.title = hostLabel(group.host);
        button.append(icon("server"), element("span", "", hostLabel(group.host)), element("small", "", group.count + " Node"));
        frame.append(button);
        scene.append(frame);
      }
      const paths = document.createElementNS(SVG, "svg");
      paths.setAttribute("width", String(GRID_WIDTH));
      paths.setAttribute("height", String(graph.height));
      paths.setAttribute("aria-hidden", "true");
      paths.classList.add("kubernetes-graph-edges");
      const activeEdges = highlightedEdges(graph, selected);
      for (const edge of graph.edges) {
        const path = document.createElementNS(SVG, "path");
        path.classList.add(edge.kind);
        if (activeEdges) path.classList.add(activeEdges.has(edge) ? "active" : "dimmed");
        path.setAttribute("d", edgePath(graph.positions.get(edge.from), graph.positions.get(edge.to), edge.lane));
        paths.append(path);
      }
      scene.append(paths);

      for (const { item, x, y, width, height } of [...graph.positions.values()].sort((a, b) => a.x - b.x || a.y - b.y)) {
        const control = element("button", "kubernetes-graph-node");
        control.type = "button";
        if (item.type === "group") control.dataset.kubernetesGroup = item.workload;
        else control.dataset.kubernetesResource = item.id;
        if (item.status) control.dataset.state = item.status;
        control.setAttribute("aria-pressed", String(selected === item.id));
        Object.assign(control.style, { left: x + "px", top: y + "px", width: width + "px", height: height + "px" });
        const meta = description(item, words);
        const nodeLabel = [item.type === "group" ? item.name : item.kind + " " + item.name, item.namespace, meta, words[item.status]].filter(Boolean).join(" · ");
        control.title = nodeLabel;
        control.setAttribute("aria-label", nodeLabel);
        const symbol = element("span", "kubernetes-graph-icon");
        symbol.append(icon(shapes[item.type]));
        const text = element("span", "kubernetes-graph-label");
        text.append(element("strong", "", item.name), element("small", "", meta));
        control.append(symbol, text);
        if (item.status) control.append(icon(stateIcons[item.status]));
        scene.append(control);
      }
      renderIcons(scene);
      if (reset || camera.fit) fitScene(reset || camera.fit === "initial");
      if (focused) {
        [...scene.querySelectorAll("button")].find(button => [button.dataset.kubernetesResource, button.dataset.kubernetesGroup, button.dataset.kubernetesFocusHost].includes(focused))?.focus({ preventScroll: true });
      }
    }

    function snapshotURL() {
      const current = params();
      const url = new URL("/monitor/kubernetes/data", location.origin);
      url.searchParams.set("cluster", root.dataset.kubernetesConnection);
      for (const filter of ["namespace", "host"]) {
        const value = current.get(filter);
        if (value && value !== NS_ALL) url.searchParams.set(filter, value);
      }
      url.searchParams.set("topology", "1");
      return url;
    }

    function loadSnapshot(force = false) {
      const url = snapshotURL();
      const scope = url.toString();
      if (!force && loadedScope === scope) return Promise.resolve(true);
      if (snapshotRequest?.scope === scope) return snapshotRequest.promise;
      snapshotRequest?.controller.abort();
      const controller = new AbortController();
      const request = { scope, controller, promise: null };
      snapshotRequest = request;
      const quiet = loadedScope === scope;
      if (!quiet) message.textContent = words.loading;
      request.promise = fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal })
        .then(async response => {
          if (!response.ok) throw new Error("HTTP " + response.status);
          const data = await response.json();
          if (snapshotRequest !== request || controller.signal.aborted) return false;
          if (!data.Topology) throw new Error(words.failed);
          resources = resourcesFrom(data.Topology);
          errors = data.Errors || {};
          loadedScope = scope;
          if (selected && !resources.has(selected)) {
            selected = "";
            closeDetails();
          }
          return true;
        })
        .catch(error => {
          if (error?.name !== "AbortError") message.textContent = words.failed;
          return false;
        })
        .finally(() => { if (snapshotRequest === request) snapshotRequest = null; });
      return request.promise;
    }

    function update(force = false) {
      const nextConnection = root.dataset.kubernetesConnection;
      if (nextConnection !== connection) {
        snapshotRequest?.controller.abort();
        loadedScope = "";
        connection = nextConnection;
        selected = "";
        resources.clear();
        expanded.clear();
        closeDetails();
      }
      const view = root.dataset.kubernetesView;
      const section = root.dataset.kubernetesSectionName;
      root.querySelectorAll("[data-kubernetes-section]").forEach(item => {
        item.hidden = view !== "list" || item.dataset.kubernetesSection !== section;
      });
      pane.hidden = view !== "topology";
      if (pane.hidden) {
        fullscreen.exit();
        if (force) loadedScope = "";
        if (selected && loadedScope !== snapshotURL().toString()) loadSnapshot();
        return;
      }
      const scope = snapshotURL().toString() + "|" + mode();
      const reset = scope !== cameraScope;
      if (reset) {
        expanded.clear();
        cameraScope = scope;
        camera.fit = "initial";
      }
      loadSnapshot(force).then(loaded => {
        if (loaded && !pane.hidden) draw(reset);
      });
    }

    function workloadURL(key, suffix, pod = "") {
      const url = new URL("/monitor/kubernetes/clusters/" + encodeURIComponent(connection) +
        "/workloads/" + key.split("/").map(encodeURIComponent).join("/") + "/" + suffix, location.origin);
      if (pod) url.searchParams.set("pod", pod);
      return url.pathname + url.search;
    }

    function detailSection(title, content) {
      const section = element("section", "kubernetes-detail-section");
      section.append(element("h3", "", title), content);
      return section;
    }

    function facts(rows) {
      const list = element("dl", "kubernetes-resource-facts");
      for (const [label, value] of rows) {
        const row = element("div");
        row.append(element("dt", "", label), element("dd", "", value || "—"));
        list.append(row);
      }
      return list;
    }

    function related(ids, endpointReady) {
      const list = element("div", "kubernetes-resource-links");
      for (const id of ids.filter(Boolean).slice(0, 40)) {
        const item = resources.get(id);
        if (!item) continue;
        const button = element("button");
        button.type = "button";
        button.dataset.kubernetesResource = id;
        const text = element("span");
        const endpointStatus = endpointReady?.get(id);
        const meta = endpointStatus === undefined ? description(item, words) : endpointStatus ? words.ready : words.notReady;
        text.append(element("strong", "", item.name), element("small", "", meta));
        button.append(icon(shapes[item.type]), text, icon("chevron-right"));
        list.append(button);
      }
      return list;
    }

    function podDetails(item) {
      const value = item.value;
      const host = resources.get(item.node);
      const runtime = facts([[words.status, value.Reason || value.Phase], [words.node, value.Node || words.pending],
        [words.physical, host ? hostLabel(host.host) : ""], [words.controller, [value.ControllerKind, value.ControllerName].filter(Boolean).join(" ")],
        [words.ready, value.Ready], [words.restarts, String(value.Restarts)], [words.containers, (value.Containers || []).join(", ")]]);
      const result = [detailSection(words.summary, runtime), detailSection(words.related, related([item.workload, item.node, ...item.services]))];
      if (value.WorkloadKey && root.dataset.kubernetesCanLogs === "true") {
        const link = element("a", "button button--compact", words.logs);
        link.href = workloadURL(value.WorkloadKey, "logs", value.Name);
        link.target = "_blank";
        link.rel = "noopener";
        result.push(link);
      }
      if (value.WorkloadKey) {
        const list = element("div", "kubernetes-detail-list", words.loading);
        result.push(detailSection(words.events, list));
        const controller = new AbortController();
        eventRequest = controller;
        fetch(workloadURL(value.WorkloadKey, "details", value.Name), { headers: { Accept: "application/json" }, signal: controller.signal })
          .then(async response => {
            if (!response.ok) throw new Error();
            const data = await response.json();
            if (controller.signal.aborted) return;
            list.replaceChildren();
            if (!data.Events?.length) list.append(element("span", "kubernetes-detail-empty", words.noEvents));
            for (const event of (data.Events || []).slice(0, 20)) {
              const row = element("div");
              row.append(element("strong", "", event.Reason), element("span", "", event.Message));
              list.append(row);
            }
          }).catch(error => {
            if (error?.name !== "AbortError") list.textContent = words.partial;
          });
      }
      return result;
    }

    function resourceDetails(item) {
      const value = item.value;
      if (item.type === "pod") return podDetails(item);
      if (item.type === "node") {
        return [detailSection(words.summary, facts([
          [words.physical, hostLabel(item.host)], [words.role, value.Role],
          ["CPU", value.CPUAvailable ? Math.round(value.CPUPercent) + "%" : ""],
          [words.memory, value.MemoryAvailable ? Math.round(value.MemoryPercent) + "%" : ""],
        ])), detailSection("Pod · " + item.pods.length, related(item.pods))];
      }
      if (item.type === "service") {
        const ports = (value.Ports || []).map(port => [port.Name || port.Protocol, port.Port + (port.TargetPort ? " → " + port.TargetPort : "")]).filter(row => row[0]);
        const result = [detailSection(words.summary, facts([["Service", value.Type], ...ports,
          [words.endpoints, errors.endpointslices ? words.endpointsUnavailable : String(item.pods.length)], [words.outside, String(value.OtherEndpoints || 0)]]))];
        if (item.pods.length || item.ingresses.length) result.push(detailSection(words.related, related([...item.pods, ...item.ingresses], item.endpointReady)));
        return result;
      }
      const rules = (value.Rules || []).map(rule => [(rule.Host || "*") + (rule.Path || "/"), [rule.Service, rule.ServicePort].filter(Boolean).join(":")]);
      return [detailSection(words.rules, facts(rules)), detailSection(words.related, related(item.services))];
    }

    function selectResource(id, trigger) {
      eventRequest?.abort();
      if (!trigger.closest("[data-kubernetes-drawer]")) focusTrigger = trigger;
      if (id.startsWith("workload:")) {
        selected = id;
        draw();
        const item = resources.get(id);
        openWorkload(workloadURL(id.slice("workload:".length), "details"), item?.name || trigger.textContent.trim());
        return;
      }
      loadSnapshot().then(loaded => {
        const item = loaded && resources.get(id);
        if (!item || !root.isConnected) return;
        selected = id;
        draw();
        showResource(item.name, [item.kind, item.namespace, words[item.status]].filter(Boolean).join(" · "), resourceDetails(item));
      });
    }

    function onClick(event) {
      const button = event.target.closest("button");
      if (!button) return;
      const { kubernetesResource: resource, kubernetesGroup: group, kubernetesFocusHost: host, kubernetesZoom: control } = button.dataset;
      if (resource) {
        selectResource(resource, button);
      } else if (group) {
        const current = expanded.get(group) || (selected === group ? 3 : 0);
        expanded.set(group, current + 8);
        draw();
        [...scene.querySelectorAll("[data-kubernetes-resource]")].find(item => item.dataset.kubernetesResource === group)?.focus({ preventScroll: true });
      } else if (host) {
        const select = root.querySelector(".kubernetes-toolbar select[name=host]");
        if (!select) return;
        select.value = select.value === host ? "" : host;
        select.form.requestSubmit();
      } else if (control) {
        if (control === "fit") fitScene();
        else zoom(control === "in" ? 1.2 : 1 / 1.2);
      } else if (button === fullscreenButton) {
        fullscreen.toggle();
      }
    }

    function pointerDown(event) {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      suppressClick = false;
      drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: camera.x, y: camera.y };
    }
    function pointerMove(event) {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
      if (!suppressClick) {
        if (Math.hypot(dx, dy) < 5) return;
        // Capture once the pointer is dragging so node buttons still receive ordinary clicks.
        canvas.setPointerCapture(event.pointerId);
        canvas.classList.add("is-panning");
        suppressClick = true;
      }
      camera.x = drag.x + dx;
      camera.y = drag.y + dy;
      camera.fit = false;
      drawCamera();
    }
    function pointerEnd(event) {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      canvas.classList.remove("is-panning");
    }
    function lostPointerCapture(event) {
      if (event.target === canvas) pointerEnd(event);
    }
    function blockDragClick(event) {
      if (!suppressClick || !event.detail) return;
      suppressClick = false;
      event.stopPropagation();
      event.preventDefault();
    }
    function onWheel(event) {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoom(event.deltaY < 0 ? 1.13 : 1 / 1.13, event.clientX - rect.left, event.clientY - rect.top);
    }

    root.addEventListener("click", onClick);
    canvas.addEventListener("pointerdown", pointerDown);
    window.addEventListener("pointermove", pointerMove);
    window.addEventListener("pointerup", pointerEnd);
    window.addEventListener("pointercancel", pointerEnd);
    canvas.addEventListener("lostpointercapture", lostPointerCapture);
    canvas.addEventListener("click", blockDragClick, true);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    let width = canvas.clientWidth, height = canvas.clientHeight;
    const resize = new ResizeObserver(() => {
      const nextWidth = canvas.clientWidth, nextHeight = canvas.clientHeight;
      if (!nextWidth || !nextHeight) return;
      if (camera.fit) fitScene(camera.fit === "initial");
      else if (width && height) {
        const dx = (nextWidth - width) / 2, dy = (nextHeight - height) / 2;
        camera.x += dx;
        camera.y += dy;
        if (drag) { drag.x += dx; drag.y += dy; }
        drawCamera();
      }
      width = nextWidth;
      height = nextHeight;
    });
    resize.observe(canvas);
    cleanups.push(() => {
      snapshotRequest?.controller.abort();
      eventRequest?.abort();
      resize.disconnect();
      root.removeEventListener("click", onClick);
      canvas.removeEventListener("pointerdown", pointerDown);
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerEnd);
      window.removeEventListener("pointercancel", pointerEnd);
      canvas.removeEventListener("lostpointercapture", lostPointerCapture);
      canvas.removeEventListener("click", blockDragClick, true);
      canvas.removeEventListener("wheel", onWheel);
    });
    update();
    return {
      update,
      selectWorkload(key, trigger) {
        eventRequest?.abort();
        selected = "workload:" + key;
        focusTrigger = trigger;
        draw();
      },
      close() {
        eventRequest?.abort();
        const previouslySelected = selected;
        selected = "";
        draw();
        if (focusTrigger?.isConnected) focusTrigger.focus({ preventScroll: true });
        else if (previouslySelected) {
          [...scene.querySelectorAll("[data-kubernetes-resource]")].find(item => item.dataset.kubernetesResource === previouslySelected)?.focus({ preventScroll: true });
        }
        focusTrigger = null;
      },
    };
  }

  window.ScriptBoardKubernetesWorkbench = setup;
})();

/* File navigation enhances the same GET forms used without JavaScript. */
window.ScriptBoardFileJump = function ({ navigate, renderIcons, makeIcon }) {
  const opener = document.querySelector('[data-file-jump-open]');
  const standalone = document.querySelector('.file-jump-page [data-file-jump-sheet]');
  let dialog, disposeSheet, opening, alive = true;
  const close = (restore = true) => {
    opening?.abort(); opening = null;
    disposeSheet?.(); disposeSheet = null;
    if (dialog) { dialog.close(); dialog.remove(); dialog = null; }
    if (restore && opener?.isConnected) requestAnimationFrame(() => opener.focus());
  };
  function enhance(sheet) {
    const en = sheet.dataset.locale === 'en-US';
    const t = (zh, english) => en ? english : zh;
    const forms = Object.fromEntries([...sheet.querySelectorAll('[data-jump-form]')].map(form => [form.dataset.jumpForm, form]));
    const tabs = [...sheet.querySelectorAll('[data-jump-tab]')];
    const search = forms.search.elements.q, address = forms.address.elements.target;
    const list = sheet.querySelector('[data-jump-results]');
    const searchStatus = sheet.querySelector('#jump-search-status'), addressStatus = sheet.querySelector('#jump-address-status');
    const go = forms.address.querySelector('button[type=submit]');
    const goLabel = go.textContent;
    const listeners = [];
    let mode = forms.address.hidden ? 'search' : 'address', timer, searching, resolving, sequence = 0, disposed = false, composing = false;
    const listen = (node, type, fn) => { node.addEventListener(type, fn); listeners.push(() => node.removeEventListener(type, fn)); };
    const emptyLabel = t('输入文件或目录名称开始搜索。', 'Enter a file or folder name to search.');
    const failureLabel = t('请求失败，请重试。', 'Request failed. Please try again.');
    function stopSearch() { clearTimeout(timer); searching?.abort(); searching = null; sequence++; forms.search.removeAttribute('aria-busy'); }
    function stopResolve() { resolving?.abort(); resolving = null; go.textContent = goLabel; go.disabled = !address.value.trim(); forms.address.removeAttribute('aria-busy'); }
    function tab(next, focus = true) {
      if (mode !== next) { stopSearch(); stopResolve(); addressStatus.textContent = ''; }
      mode = next;
      tabs.forEach(item => { const selected = item.dataset.jumpTab === mode; item.setAttribute('role', 'tab'); item.setAttribute('aria-selected', String(selected)); item.setAttribute('aria-controls', `jump-${item.dataset.jumpTab}-panel`); item.tabIndex = selected ? 0 : -1; item.removeAttribute('aria-current'); });
      Object.entries(forms).forEach(([name, form]) => { form.hidden = name !== mode; form.setAttribute('role', 'tabpanel'); form.setAttribute('aria-labelledby', `jump-${name}-tab`); });
      if (focus) (mode === 'address' ? address : search).focus();
      if (mode === 'search' && !search.value.trim()) searchStatus.textContent = emptyLabel;
    }
    tabs[0].parentElement.setAttribute('role', 'tablist');
    tabs.forEach(item => {
      listen(item, 'click', event => { event.preventDefault(); tab(item.dataset.jumpTab); if (mode === 'search') runSearch(); });
      listen(item, 'keydown', event => { if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return; event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1-tabs.indexOf(item); tab(tabs[next].dataset.jumpTab, false); tabs[next].focus(); if (mode === 'search') runSearch(); });
    });
    function formURL(form) { const url = new URL(form.action); url.search = new URLSearchParams(new FormData(form)).toString(); return url; }
    async function json(url, controller) {
      url.searchParams.set('format', 'json');
      const response = await fetch(url, { credentials:'same-origin', signal:controller.signal, headers:{Accept:'application/json'} });
      if (response.redirected && new URL(response.url).pathname === '/login') throw Error(t('登录已过期，请刷新页面后重新登录。', 'Your session expired. Refresh this page to sign in.'));
      if (!response.headers.get('content-type')?.includes('application/json')) throw Error(failureLabel);
      const result = await response.json();
      if (!response.ok || result.Error) throw Error(result.Error || failureLabel);
      return result;
    }
    async function resolve(url, status) {
      if (resolving) return;
      const controller = new AbortController(); resolving = controller;
      stopSearch(); go.disabled = true; go.textContent = t('正在跳转…','Opening…'); forms.address.setAttribute('aria-busy','true');
      status.textContent = t('正在跳转…','Opening…');
      try {
        const result = await json(url, controller);
        if (disposed || resolving !== controller) return;
        const destination = new URL(result.url, location.href);
        if (destination.origin !== location.origin || destination.pathname !== '/resources/files') throw Error(failureLabel);
        // Commit the destination page only after its full listing can be read.
        await navigate(destination.href, true, { deferredData:false, returnFocus:opener || address, signal:controller.signal });
      } catch(error) { if (!disposed && !controller.signal.aborted) status.textContent = error.message || failureLabel; }
      finally { if (resolving === controller) { stopResolve(); if (status.textContent === t('正在跳转…','Opening…')) status.textContent = ''; } }
    }
    async function runSearch() {
      stopSearch();
      if (mode !== 'search' || composing || disposed) return;
      list.replaceChildren();
      if (!search.value.trim()) { searchStatus.textContent = emptyLabel; return; }
      const controller = new AbortController(); searching = controller; const current = sequence;
      searchStatus.textContent = t('正在搜索…','Searching…'); forms.search.setAttribute('aria-busy','true');
      try {
        const result = await json(formURL(forms.search), controller);
        if (disposed || current !== sequence) return;
        for (const entry of result.Entries) {
          const li = document.createElement('li'), link = document.createElement('a'), content = document.createElement('span'), name = document.createElement('strong'), path = document.createElement('small');
          link.href = entry.url; link.dataset.jumpResult = ''; path.textContent = entry.path;
          for (const part of entry.parts) { if (part.Match) { const mark=document.createElement('mark'); mark.textContent=part.Text; name.append(mark); } else name.append(document.createTextNode(part.Text)); }
          content.append(name,path); link.append(makeIcon(entry.kind === 'directory' ? 'folder' : 'file'),content,makeIcon('arrow-right')); li.append(link); list.append(li);
        }
        searchStatus.textContent = result.Entries.length ? t(`找到 ${result.Entries.length} 项`,`Found ${result.Entries.length} ${result.Entries.length === 1 ? 'item' : 'items'}`) : t('没有找到匹配项，请更换关键词或范围。','No matches. Try another name or search scope.');
        if (result.Partial) searchStatus.textContent += t(' 仅显示部分结果：已达到搜索上限或部分目录无法读取，请缩小范围。',' Partial results: a search limit was reached or some directories could not be read. Narrow the scope.');
        renderIcons();
      } catch(error) { if (!disposed && !controller.signal.aborted) searchStatus.textContent = error.message || failureLabel; }
      finally { if (searching === controller) { searching = null; forms.search.removeAttribute('aria-busy'); } }
    }
    listen(forms.address, 'submit', event => { event.preventDefault(); if (!composing && address.value.trim()) resolve(formURL(forms.address), addressStatus); });
    listen(address, 'input', () => { stopResolve(); addressStatus.textContent = ''; });
    listen(forms.search, 'submit', event => { event.preventDefault(); if (!composing) runSearch(); });
    listen(search, 'input', () => { stopSearch(); list.replaceChildren(); searchStatus.textContent = search.value.trim() ? t('正在搜索…','Searching…') : emptyLabel; if (!composing) timer=setTimeout(runSearch,300); });
    listen(search, 'compositionstart', () => { composing=true; stopSearch(); });
    listen(search, 'compositionend', () => { composing=false; timer=setTimeout(runSearch,300); });
    listen(forms.search.elements.scope, 'change', () => { sheet.querySelector('[data-jump-all-hint]').hidden = forms.search.elements.scope.value !== 'all'; runSearch(); });
    listen(list, 'click', event => { const link=event.target.closest('[data-jump-result]'); if (!link || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; event.preventDefault(); resolve(new URL(link.href),searchStatus); });
    listen(sheet, 'keydown', event => {
      // Handle Escape before a search input consumes it to clear its value.
      if (event.key === 'Escape' && dialog && !event.isComposing) { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.isComposing || !['ArrowDown','ArrowUp'].includes(event.key) || mode!=='search' || (event.target!==search && !event.target.closest('[data-jump-result]'))) return;
      const results=[...list.querySelectorAll('a')]; if(!results.length)return;
      event.preventDefault(); const index=results.indexOf(document.activeElement), next=index+(event.key==='ArrowDown'?1:-1);
      if(next<0 && index>=0) search.focus(); else results[index<0 ? (event.key==='ArrowDown'?0:results.length-1) : Math.min(next,results.length-1)].focus();
    });
    if (dialog) sheet.querySelectorAll('[data-jump-close]').forEach(link => listen(link,'click',event=>{event.preventDefault();close();}));
    tab(mode, false); go.disabled = !address.value.trim();
    return () => { disposed=true; stopSearch(); stopResolve(); listeners.forEach(fn=>fn()); };
  }
  async function open(event) {
    if(event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
    event.preventDefault(); if(opening || dialog)return;
    const controller = new AbortController(); opening=controller; opener.setAttribute('aria-busy','true');
    try {
      const response=await fetch(opener.href,{signal:controller.signal,credentials:'same-origin'});
      if(!response.ok)throw Error('open');
      const documentResult=new DOMParser().parseFromString(await response.text(),'text/html');
      const sheet=documentResult.querySelector('[data-file-jump-sheet]'); if(!sheet)throw Error('open');
      if(!alive || controller.signal.aborted)return;
      dialog=document.createElement('dialog'); dialog.className='action-dialog file-jump-dialog'; dialog.setAttribute('aria-labelledby','file-jump-title'); dialog.append(document.importNode(sheet,true)); document.body.append(dialog);
      dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
      dialog.addEventListener('click',event=>{if(event.target===dialog)close();});
      disposeSheet=enhance(dialog.querySelector('[data-file-jump-sheet]')); renderIcons(); dialog.showModal();
      const input=dialog.querySelector('#jump-path'); input.focus(); input.select();
    } catch(error) { if(alive && !controller.signal.aborted) navigate(opener.href,true); }
    finally { if(opening===controller)opening=null; opener.removeAttribute('aria-busy'); }
  }
  opener?.addEventListener('click',open);
  if(standalone)disposeSheet=enhance(standalone);
  return () => { alive=false; opener?.removeEventListener('click',open); close(false); };
};

// Keep the local setup credential out of request URLs and clear it from browser history.
if (window.location.pathname === "/setup" && window.location.hash.startsWith("#token=")) {
  const setupToken = window.location.hash.slice(7);
  window.history.replaceState(null, "", window.location.pathname);
  const tokenInput = document.querySelector("[data-setup-form] [name=token]");
  if (tokenInput) tokenInput.value = setupToken;
}

(() => {
  "use strict";

  const iconPaths = {
    "link": '<path d="M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    "timer": '<path d="M10 2h4M12 14l3-3"/><circle cx="12" cy="14" r="8"/>',
    "move": '<path d="m5 9-3 3 3 3m4-10 3-3 3 3m4 4 3 3-3 3m-4 4-3 3-3-3M2 12h20M12 2v20"/>',
    "locate-fixed": '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
    "maximize": '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3m-5 13h3a2 2 0 0 0 2-2v-3m-13 5H5a2 2 0 0 1-2-2v-3"/>',
    "minimize": '<path d="M8 3v3a2 2 0 0 1-2 2H3m13-5v3a2 2 0 0 0 2 2h3m-5 13v-3a2 2 0 0 1 2-2h3m-13 5v-3a2 2 0 0 0-2-2H3"/>',
    "undo-2": '<path d="M3 7v6h6M3 13a8 8 0 1 1 2.5 5.5"/>',
    "chevron-left": '<path d="m15 18-6-6 6-6"/>',
    "chevron-up": '<path d="m18 15-6-6-6 6"/>',
    "circle": '<circle cx="12" cy="12" r="10"/>',
    "layout-dashboard": '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    "activity": '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    "archive": '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    "app-window": '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M2 8h20"/><path d="M6 6h.01"/><path d="M10 6h.01"/>',
    "arrow-down": '<path d="m6 9 6 6 6-6"/><path d="M12 3v12"/>',
    "arrow-down-to-line": '<path d="M12 17V3"/><path d="m6 11 6 6 6-6"/><path d="M19 21H5"/>',
    "arrow-left": '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    "arrow-right": '<path d="m12 5 7 7-7 7"/><path d="M5 12h14"/>',
    "arrow-up": '<path d="m18 15-6-6-6 6"/><path d="M12 21V9"/>',
    "arrow-up-from-line": '<path d="m18 9-6-6-6 6"/><path d="M12 3v14"/><path d="M5 21h14"/>',
    "arrow-up-down": '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
    "arrow-up-to-line": '<path d="M5 3h14"/><path d="m18 13-6-6-6 6"/><path d="M12 7v14"/>',
    "at-sign": '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
    "bookmark-plus": '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h5"/><path d="M19 3v6"/><path d="M16 6h6"/>',
    "box": '<path d="m21 8-9-5-9 5 9 5 9-5Z"/><path d="m3 8 9 5 9-5"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    "braces": '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
    "calendar-clock": '<path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 2v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M17 14v2l1 1"/>',
    "calendar-plus": '<path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 2v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M12 14v4"/><path d="M10 16h4"/>',
    "check": '<path d="m20 6-11 11-5-5"/>',
    "circle-check": '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    "circle-stop": '<circle cx="12" cy="12" r="10"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
    "chevron-down": '<path d="m6 9 6 6 6-6"/>',
    "chevrons-up-down": '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
    "chevron-right": '<path d="m9 18 6-6-6-6"/>',
    "circle-user-round": '<path d="M18 20a6 6 0 0 0-12 0"/><circle cx="12" cy="10" r="4"/><circle cx="12" cy="12" r="10"/>',
    "circle-x": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
    "clock-alert": '<circle cx="12" cy="13" r="8"/><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/>',
    "copy": '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    "code": '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
    "cpu": '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
    "database": '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5"/><path d="M3 12c0 1.7 4 3 9 3s9-1.3 9-3"/>',
    "download": '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
    "ellipsis": '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    "type": '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
    "eraser": '<path d="m7 21-4-4a2.8 2.8 0 0 1 0-4L13 3a2.8 2.8 0 0 1 4 0l4 4a2.8 2.8 0 0 1 0 4L11 21"/><path d="m5 11 9 9"/><path d="M5 21h14"/>',
    "eye": '<path d="M2.1 12a10.7 10.7 0 0 1 19.8 0 10.7 10.7 0 0 1-19.8 0"/><circle cx="12" cy="12" r="3"/>',
    "eye-off": '<path d="m2 2 20 20"/><path d="M6.7 6.7A11.7 11.7 0 0 0 2.1 12a10.7 10.7 0 0 0 14.1 5.2"/><path d="M10.7 10.7a3 3 0 0 0 4.2 4.2"/><path d="M14.3 5.2A10.7 10.7 0 0 1 21.9 12a11.8 11.8 0 0 1-2.2 3.2"/>',
    "external-link": '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    "file": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    "file-cog": '<path d="M14 2H6a2 2 0 0 0-2 2v8"/><path d="M14 2v6h6"/><circle cx="13" cy="18" r="3"/><path d="m15.6 16.5.9-.5M10.4 19.5l-.9.5M15.6 19.5l.9.5M10.4 16.5l-.9-.5"/>',
    "file-lock-2": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h7"/><path d="M14 2v6h6"/><rect x="14" y="15" width="8" height="6" rx="1"/><path d="M16 15v-2a2 2 0 0 1 4 0v2"/>',
    "file-terminal": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m8 13 2 2-2 2"/><path d="M12 17h4"/>',
    "file-text": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
    "file-plus-2": '<path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M3 15h6"/><path d="M6 18v-6"/>',
    "git-branch": '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    "files": '<path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z"/><path d="M3 7v13a2 2 0 0 0 2 2h9"/>',
    "folder": '<path d="M3 6h5l2 2h11v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    "folder-code": '<path d="M10 10.5 8 12l2 1.5M14 10.5l2 1.5-2 1.5"/><path d="M2 6h5l2 2h13"/><path d="M2 6v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8"/>',
    "folder-input": '<path d="M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"/><path d="M2 13h10"/><path d="m9 16 3-3-3-3"/>',
    "folder-open": '<path d="M6 14l1.5-3h13l-2 7a2 2 0 0 1-2 1H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1"/>',
    "folder-plus": '<path d="M12 10v6M9 13h6"/><path d="M3 6h5l2 2h11v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    "globe-2": '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 0 20"/><path d="M12 2a15.3 15.3 0 0 0 0 20"/>',
    "hard-drive": '<path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/><path d="M2 12h20"/><path d="M6 16h.01M10 16h.01"/>',
    "image": '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3-3a2 2 0 0 0-3 0l-9 9"/>',
    "inbox": '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    "info": '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    "key-round": '<path d="M2.6 16.8a6 6 0 1 0 8.6-8.3A6 6 0 0 0 2.6 16.8"/><path d="m15 9 6-6M17 5l2 2M14 8l2 2"/>',
    "languages": '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
    "loader-circle": '<path d="M21 12a9 9 0 1 1-6.2-8.6"/>',
    "lock": '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    "log-out": '<path d="M10 17l5-5-5-5"/><path d="M15 12H3"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>',
    "memory-stick": '<path d="M6 19v-3M10 19v-3M14 19v-3M18 19v-3M8 11V9M16 11V9"/><rect x="2" y="5" width="20" height="11" rx="2"/>',
    "minus": '<path d="M5 12h14"/>',
    "message-square": '<path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/>',
    "network": '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3h14v3M12 12V8"/>',
    "panel-left-open": '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
    "panel-left-close": '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m17 9-3 3 3 3"/>',
	"package": '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    "pause": '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    "pencil": '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/>',
    "pin": '<path d="M12 17v5"/><path d="M5 17h14"/><path d="M15 3.5c0 2 1 3.5 2 4.5H7c1-1 2-2.5 2-4.5"/><path d="M9 3h6"/>',
    "pin-off": '<path d="M12 17v5"/><path d="M5 17h12"/><path d="M4 4 20 20"/><path d="M9 3h6"/><path d="M15 3.5c0 2 1 3.5 2 4.5h-4"/><path d="M7 8c.7-.7 1.4-1.8 1.8-3"/>',
    "play": '<path d="m6 3 14 9-14 9z"/>',
    "plus": '<path d="M5 12h14M12 5v14"/>',
    "power": '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
    "refresh-cw": '<path d="M21 12a9 9 0 0 0-15.2-6.5L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 15.2 6.5L21 16"/><path d="M16 16h5v5"/>',
    "rotate-cw": '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
    "bell": '<path d="M10.3 21a2 2 0 0 0 3.4 0"/><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/>',
    "table": '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18M9 9v12"/>',
    "list-filter": '<path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/>',
    "list-checks": '<path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="m3 17 2 2 4-4"/><path d="M13 12h8"/><path d="M13 18h8"/>',
    "rotate-ccw": '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    "scroll-text": '<path d="M15 12h-5M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1H11v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2h4"/>',
    "search": '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    "scan-search": '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3"/><path d="m16 16-1.9-1.9"/>',
    "search-x": '<path d="m13.5 8.5-5 5"/><path d="m8.5 8.5 5 5"/><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    "send": '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    "settings": '<path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.2a2 2 0 0 1-2 0l-.1-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.1.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.1.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.1-.1a2 2 0 0 1 2 0l.4.2a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.2a2 2 0 0 1 2 0l.1.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.1-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.1-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.1.1a2 2 0 0 1-2 0l-.4-.2a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    "shield-check": '<path d="M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3z"/><path d="m9 12 2 2 4-4"/>',
    "shield-alert": '<path d="M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    "shield-plus": '<path d="M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3z"/><path d="M12 8v4"/><path d="M10 10h4"/>',
    "shield-question": '<path d="M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3z"/><path d="M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    "sliders-horizontal": '<path d="M21 4h-7"/><path d="M10 4H3"/><path d="M21 12h-9"/><path d="M8 12H3"/><path d="M21 20h-5"/><path d="M12 20H3"/><path d="M14 2v4"/><path d="M8 10v4"/><path d="M16 18v4"/>',
    "sparkles": '<path d="m12 3-1.5 4.5L6 9l4.5 1.5L12 15l1.5-4.5L18 9l-4.5-1.5z"/><path d="M5 3v4M3 5h4M19 16v5M16.5 18.5h5"/>',
    "square": '<rect x="3" y="3" width="18" height="18" rx="2"/>',
    "square-pen": '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/>',
    "square-terminal": '<path d="m7 7 3 3-3 3M13 13h4"/><rect x="3" y="3" width="18" height="18" rx="2"/>',
    "save": '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
    "terminal": '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
    "trash-2": '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>',
    "triangle-alert": '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4M12 17h.01"/>',
    "unlock": '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
    "upload": '<path d="M12 3v12M17 8l-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
    "usb": '<circle cx="10" cy="7" r="1"/><circle cx="4" cy="20" r="1"/><path d="M4.7 19.3 19 5"/><path d="m21 3-3 1 2 2Z"/><path d="M9.26 7.68 5 12l2 5"/><path d="m10 14 5 2 3.5-3.5"/><path d="m18 12 1-1 1 1-1 1Z"/>',
    "user-round": '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
    "user-check": '<path d="M2 21a8 8 0 0 1 13.292-6"/><circle cx="10" cy="8" r="5"/><path d="m16 19 2 2 4-4"/>',
    "user-plus": '<path d="M2 21a8 8 0 0 1 13.292-6"/><circle cx="10" cy="8" r="5"/><path d="M19 16v6"/><path d="M22 19h-6"/>',
    "user-x": '<path d="M2 21a8 8 0 0 1 11.873-7"/><circle cx="10" cy="8" r="5"/><path d="m17 17 5 5"/><path d="m22 17-5 5"/>',
    "wrench": '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    "users": '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    "x": '<path d="M18 6 6 18M6 6l12 12"/>',
    "zap": '<path d="M4 14a1 1 0 0 1-.8-1.6l9-11a.5.5 0 0 1 .9.4L12 8.5A1 1 0 0 0 13 10h7a1 1 0 0 1 .8 1.6l-9 11a.5.5 0 0 1-.9-.4L12 15.5A1 1 0 0 0 11 14z"/>',
    "alert-octagon": '<path d="M12 16h.01"/><path d="M12 8v4"/><path d="M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z"/>',
    "alert-triangle": '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3z"/><path d="M12 9v4M12 17h.01"/>',
    "book-open": '<path d="M12 5v16"/><path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"/>',
    "brain": '<path d="M12 18V5"/><path d="M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4"/><path d="M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5"/><path d="M17.997 5.125a4 4 0 0 1 2.526 5.77"/><path d="M18 18a4 4 0 0 0 2-7.464"/><path d="M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517"/><path d="M6 18a4 4 0 0 1-2-7.464"/><path d="M6.003 5.125a4 4 0 0 0-2.526 5.77"/>',
    "calendar": '<path d="M8 2v3"/><path d="M16 2v3"/><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/>',
    "check-circle-2": '<path d="M21.801 10A10 10 0 1 1 17 3.335"/><path d="m9 11 3 3L22 4"/>',
    "circle-dot": '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1"/>',
    "gauge": '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    "globe": '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    "history": '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    "columns-3": '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18M15 3v18"/>',
    "layout-grid": '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    "loader": '<path d="M12 2v4"/><path d="m16.2 7.8 2.9-2.9"/><path d="M18 12h4"/><path d="m16.2 16.2 2.9 2.9"/><path d="M12 18v4"/><path d="m4.9 19.1 2.9-2.9"/><path d="M2 12h4"/><path d="m4.9 4.9 2.9 2.9"/>',
    "moon": '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
    "more-horizontal": '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    "panel-right": '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
    "play-circle": '<path d="M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z"/><circle cx="12" cy="12" r="10"/>',
    "plug": '<path d="M12 22v-5"/><path d="M15 8V2"/><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"/><path d="M9 8V2"/>',
    "puzzle": '<path d="M14 7V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v3H7a2 2 0 0 0-2 2v3H2a2 2 0 1 0 0 4h3v3a2 2 0 0 0 2 2h3v-3a2 2 0 1 1 4 0v3h3a2 2 0 0 0 2-2v-3h3a2 2 0 1 0 0-4h-3V9a2 2 0 0 0-2-2z"/>',
    "plus-circle": '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/>',
    "route": '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    "shapes": '<path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/>',
    "shield": '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    "sun": '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    "terminal-square": '<path d="m7 7 3 3-3 3M13 13h4"/><rect x="3" y="3" width="18" height="18" rx="2"/>',
    "waypoints": '<path d="m10.586 5.414-5.172 5.172"/><path d="m18.586 13.414-5.172 5.172"/><path d="M6 12h12"/><circle cx="12" cy="20" r="2"/><circle cx="12" cy="4" r="2"/><circle cx="20" cy="12" r="2"/><circle cx="4" cy="12" r="2"/>',
    "x-circle": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
    "list-tree": '<path d="M8 5h13"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="M3 10a2 2 0 0 0 2 2h3"/><path d="M3 5v12a2 2 0 0 0 2 2h3"/>',
    "grip-vertical": '<circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/>',
    "server": '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  };

  const appScript = document.currentScript || document.querySelector('script[src*="/assets/app-v2.js"]');
  const appAssetVersion = appScript ? new URL(appScript.src, location.href).searchParams.get("v") : "";
  const versionedAssetURL = path => appAssetVersion
    ? `${path}?v=${encodeURIComponent(appAssetVersion)}`
    : path;
  const websiteFaultColorKey = "scriptboard.websiteFaultColor";
  const sidebarCollapsedKey = "scriptboard.sidebarCollapsed";
  const readWebsiteFaultColor = () => {
    try {
      const value = localStorage.getItem(websiteFaultColorKey);
      return value === "magenta" ? "magenta" : "red";
    } catch {
      return "red";
    }
  };
  const applyWebsiteFaultColor = color => {
    document.documentElement.dataset.websiteFaultColor = color === "magenta" ? "magenta" : "red";
  };
  applyWebsiteFaultColor(readWebsiteFaultColor());

  let cleanupPage = () => {};
  let markdownLibrariesPromise = null;
  const scriptAssetPromises = new Map();
  let navigationBusy = false;
  let navigationSequence = 0;
  let navigationRequest = null;
  let taskPanelState = null;
  let taskPanelRequest = null;
  let taskPanelHistoryClosePending = false;
  let taskPanelRefreshAfterCloseURL = "";
  let taskPanelGroupRefreshAfterClose = null;
  let activeFileConflictDialog = null;
  let activeServerErrorDialog = null;
  let activeActionDialog = null;
  let activeUploadResultsDialog = null;
  const droppedFolderUploads = new WeakMap();

  class StepUpCancelledError extends Error {
    constructor() { super("Step-up cancelled"); this.name = "StepUpCancelledError"; }
  }
  window.ScriptBoardStepUpCancelled = error => error instanceof StepUpCancelledError;

  const locale = () => document.documentElement.lang === "zh-CN" ? "zh-CN" : "en-US";
  const copy = {
    "zh-CN": {
      current: "数据正常", attention: "需要关注", stale: "数据已过期",
      activeRuns: "个活动 Run", processing: "处理中…", complete: "实时输出已结束",
      connected: "实时输出已连接", disconnected: "实时输出连接中断",
      loading: "加载中…", loadFailed: "页面加载失败", retry: "重试",
      submitFailed: "操作未完成，请检查网络后重试。为避免重复操作，ScriptBoard 不会自动再次提交。",
      serverErrorClose: "关闭", serverErrorRetry: "重新载入", serverErrorRetryTask: "重新打开", serverErrorRetryAction: "重新提交",
      serverErrorRefresh: "刷新当前页面", serverErrorDetails: "技术详情", serverErrorRequest: "请求",
      serverErrorCopyDetails: "复制错误详情", serverErrorDetailsCopied: "错误详情已复制", serverErrorDetailsCopyFailed: "复制错误详情失败",
      serverErrorPreserved: "当前工作区已保留", serverErrorNoResubmit: "未自动重试，避免重复执行写操作",
      confirmTitle: "确认操作", confirmDescription: "请确认是否继续执行此操作。", confirmCancel: "取消", confirmAction: "确认",
	  stepUpTitle: "再次验证身份", stepUpDescription: "此操作需要近期身份验证。验证完成后会自动继续当前操作。",
	  stepUpPassword: "当前密码", stepUpCode: "安全验证码或恢复码", stepUpCodeHint: "请输入认证器动态码或一个未使用的恢复码",
	  stepUpUsePasskey: "使用通行密钥", stepUpContinue: "验证并继续", stepUpUnavailable: "暂时无法完成身份验证，请稍后重试。",
      websiteNormal: "网站监控正常", websiteNoOpenIssues: "没有故障或待复核项",
      websiteDownOne: "个网站故障", websiteDownMany: "个网站故障",
      websiteVerifyingOne: "个正在复核", websiteVerifyingMany: "个正在复核",
      websiteNoConfirmedFailure: "没有已确认的网站故障",
      secondShort: "秒", minuteShort: "分", hourShort: "小时",
      conflictTitle: "已有同名文件", conflictDescription: "选择如何处理同名文件。默认不会覆盖任何内容。",
      conflictBatchDescription: "这个选择将应用到本次上传中的所有同名文件。",
      conflictSkip: "跳过", conflictOverwrite: "覆盖", conflictRename: "重命名", conflictClose: "关闭",
      conflictOverwriteNote: "覆盖前，当前文件会先移入回收站。",
      conflictOverwriteUnavailable: "部分条目正在使用或不是普通文件，不能覆盖。",
      conflictQuickRunTitle: "同步快捷执行版本",
      conflictQuickRunDescription: "覆盖会使关联快捷执行的脚本摘要失效。选择同步后，将为关联项发布包含新脚本摘要的下一版本。",
      conflictQuickRunChoice: "同步更新 %d 个快捷执行版本",
      conflictMore: "个其他同名文件",
      statuses: {
        starting: "正在启动", running: "运行中", stopping: "正在停止", timing_out: "正在超时终止",
        succeeded: "成功", failed: "失败", stopped: "已停止", timed_out: "已超时", rejected: "已拒绝"
      }
    },
    "en-US": {
      current: "Data current", attention: "Attention needed", stale: "Data stale",
      activeRuns: "active Runs", processing: "Processing…", complete: "Live output complete",
      connected: "Live output connected", disconnected: "Live output disconnected",
      loading: "Loading…", loadFailed: "Unable to load this page", retry: "Retry",
      submitFailed: "The action did not complete. Check your connection and retry. ScriptBoard will not resubmit it automatically.",
      serverErrorClose: "Close", serverErrorRetry: "Reload", serverErrorRetryTask: "Reopen", serverErrorRetryAction: "Submit again",
      serverErrorRefresh: "Refresh current page", serverErrorDetails: "Technical details", serverErrorRequest: "Request",
      serverErrorCopyDetails: "Copy error details", serverErrorDetailsCopied: "Error details copied", serverErrorDetailsCopyFailed: "Failed to copy error details",
      serverErrorPreserved: "The current workspace is preserved", serverErrorNoResubmit: "Not retried automatically to avoid repeating a write",
      confirmTitle: "Confirm action", confirmDescription: "Confirm that you want to continue with this action.", confirmCancel: "Cancel", confirmAction: "Confirm",
	  stepUpTitle: "Verify your identity", stepUpDescription: "This action requires recent authentication. The current action will continue automatically after verification.",
	  stepUpPassword: "Current password", stepUpCode: "Security or recovery code", stepUpCodeHint: "Enter an authenticator code or an unused recovery code",
	  stepUpUsePasskey: "Use passkey", stepUpContinue: "Verify and continue", stepUpUnavailable: "Identity verification is temporarily unavailable. Try again later.",
      websiteNormal: "Website monitoring normal", websiteNoOpenIssues: "No failures or pending verifications",
      websiteDownOne: "website down", websiteDownMany: "websites down",
      websiteVerifyingOne: "website under verification", websiteVerifyingMany: "websites under verification",
      websiteNoConfirmedFailure: "No confirmed website failures",
      secondShort: "s", minuteShort: "m", hourShort: "h",
      conflictTitle: "A file with this name already exists",
      conflictDescription: "Choose how to handle name conflicts. Nothing is overwritten by default.",
      conflictBatchDescription: "Your choice applies to every name conflict in this upload.",
      conflictSkip: "Skip", conflictOverwrite: "Overwrite", conflictRename: "Rename", conflictClose: "Close",
      conflictOverwriteNote: "Before overwriting, the current file is moved to Trash.",
      conflictOverwriteUnavailable: "Some items are in use or are not regular files and cannot be overwritten.",
      conflictQuickRunTitle: "Synchronize Quick Run versions",
      conflictQuickRunDescription: "Overwriting invalidates the saved script digest for related Quick Runs. Synchronizing publishes their next version with the new digest.",
      conflictQuickRunChoice: "Synchronize %d Quick Run version(s)",
      conflictMore: "more name conflicts",
      statuses: {
        starting: "Starting", running: "Running", stopping: "Stopping", timing_out: "Timing out",
        succeeded: "Succeeded", failed: "Failed", stopped: "Stopped", timed_out: "Timed out", rejected: "Rejected"
      }
    }
  };
  const words = () => copy[locale()];
	window.ScriptBoardWords = words;

  function makeIcon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("lucide", `lucide-${name}`);
    svg.innerHTML = iconPaths[name] || iconPaths.activity;
    return svg;
  }

  async function copyTextToClipboard(text) {
    const value = String(text ?? "");
    let clipboardError = null;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value);
        return;
      } catch (error) {
        clipboardError = error;
      }
    }

    // Remote plain-HTTP origins do not expose Async Clipboard, so retain a
    // user-gesture fallback for LAN deployments and restore the page state.
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const selection = document.getSelection();
    const selectedRanges = selection
      ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index).cloneRange())
      : [];
    const fallback = document.createElement("textarea");
    fallback.value = value;
    fallback.setAttribute("readonly", "");
    fallback.style.position = "fixed";
    fallback.style.left = "-9999px";
    fallback.style.top = "0";
    fallback.style.opacity = "0";
    // 修复模态错误弹窗内降级复制无法聚焦：将临时输入框放进当前弹窗，而不是不可交互的弹窗外页面。
    const fallbackHost = activeElement?.closest("dialog[open]") || document.body;
    fallbackHost.append(fallback);
    fallback.focus({ preventScroll: true });
    fallback.select();
    fallback.setSelectionRange(0, fallback.value.length);

    let copied = false;
    try {
      copied = document.execCommand("copy");
    } finally {
      fallback.remove();
      if (selection) {
        selection.removeAllRanges();
        selectedRanges.forEach(range => selection.addRange(range));
      }
      activeElement?.focus({ preventScroll: true });
    }
    if (!copied) throw clipboardError || new Error("Clipboard copy failed");
  }
  window.ScriptBoardCopyText = copyTextToClipboard;

  function renderIcons(root = document) {
    root.querySelectorAll("[data-lucide]:not([data-icon-ready])").forEach(target => {
      target.prepend(makeIcon(target.dataset.lucide));
      target.dataset.iconReady = "";
    });
  }
  window.ScriptBoardRenderIcons = renderIcons;

  function initIconTooltipLayer() {
    const tooltip = document.createElement("div");
    tooltip.id = "icon-tooltip-layer";
    tooltip.className = "icon-tooltip-layer";
    tooltip.setAttribute("role", "tooltip");
    tooltip.setAttribute("popover", "manual");
    tooltip.hidden = true;
    document.body.append(tooltip);
    document.documentElement.classList.add("has-icon-tooltip-layer");

    let activeTarget = null;
    let revealFrame = 0;
    const supportsPopover = typeof tooltip.showPopover === "function";
    const isTooltipTarget = target => target instanceof Element
      ? target.closest(".icon-tooltip[data-tooltip]")
      : null;
    const position = () => {
      if (!activeTarget || tooltip.hidden) return;
      const anchor = activeTarget.getBoundingClientRect();
      const bounds = tooltip.getBoundingClientRect();
      const viewportPadding = 8;
      const gap = 11;
      let top = anchor.top - bounds.height - gap;
      let placement = "top";
      if (top < viewportPadding) {
        top = anchor.bottom + gap;
        placement = "bottom";
      }
      const left = Math.min(
        Math.max(anchor.left + (anchor.width - bounds.width) / 2, viewportPadding),
        Math.max(viewportPadding, window.innerWidth - bounds.width - viewportPadding),
      );
      tooltip.dataset.placement = placement;
      tooltip.style.top = `${Math.round(top)}px`;
      tooltip.style.left = `${Math.round(left)}px`;
    };
    const hide = target => {
      if (!activeTarget || (target && target !== activeTarget)) return;
      activeTarget = null;
      window.cancelAnimationFrame(revealFrame);
      delete tooltip.dataset.visible;
      delete tooltip.dataset.open;
      if (supportsPopover && tooltip.matches(":popover-open")) tooltip.hidePopover();
      tooltip.hidden = true;
    };
    const show = target => {
      const label = target?.dataset.tooltip?.trim();
      if (!label) return;
      activeTarget = target;
      tooltip.textContent = label;
      tooltip.hidden = false;
      tooltip.dataset.open = "true";
      if (supportsPopover && !tooltip.matches(":popover-open")) tooltip.showPopover();
      position();
      window.cancelAnimationFrame(revealFrame);
      revealFrame = window.requestAnimationFrame(() => {
        if (activeTarget === target) tooltip.dataset.visible = "true";
      });
    };

    document.addEventListener("pointerover", event => {
      const target = isTooltipTarget(event.target);
      if (target && !target.contains(event.relatedTarget)) show(target);
    });
    document.addEventListener("pointerout", event => {
      const target = isTooltipTarget(event.target);
      if (target && !target.contains(event.relatedTarget)) hide(target);
    });
    document.addEventListener("focusin", event => {
      const target = isTooltipTarget(event.target);
      if (target) show(target);
    });
    document.addEventListener("focusout", event => {
      const target = isTooltipTarget(event.target);
      if (target) hide(target);
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") hide();
    });
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    new MutationObserver(records => {
      if (activeTarget && records.some(record => record.target === activeTarget)) show(activeTarget);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-tooltip"], subtree: true });
  }

  function localizeTimes(root = document) {
    const formatter = new Intl.DateTimeFormat(locale(), {
      year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit"
    });
    root.querySelectorAll("time[data-local-time][datetime]").forEach(element => {
      const value = new Date(element.dateTime);
      if (!Number.isNaN(value.valueOf())) element.textContent = formatter.format(value);
    });
  }

  function loadScriptAsset(path, ready) {
    const current = ready();
    if (current) return Promise.resolve(current);
    if (scriptAssetPromises.has(path)) return scriptAssetPromises.get(path);
    const promise = new Promise((resolve, reject) => {
      const source = versionedAssetURL(path);
      const existing = Array.from(document.scripts).find(script => {
        try {
          return new URL(script.src, location.href).pathname === path;
        } catch {
          return false;
        }
      });
      const script = existing || document.createElement("script");
      const finish = () => {
        const loaded = ready();
        if (loaded) resolve(loaded);
        else reject(new Error(`${path} did not initialize`));
      };
      script.addEventListener("load", finish, { once: true });
      script.addEventListener("error", () => reject(new Error(`Unable to load ${path}`)), { once: true });
      if (!existing) {
        script.src = source;
        script.async = true;
        script.dataset.scriptboardAsset = path;
        document.head.append(script);
      }
    });
    scriptAssetPromises.set(path, promise);
    return promise;
  }

  function loadMarkdownLibraries() {
    if (!markdownLibrariesPromise) {
      markdownLibrariesPromise = Promise.all([
        loadScriptAsset("/assets/markdown-it.min.js", () => window.markdownit),
        loadScriptAsset("/assets/purify.min.js", () => window.DOMPurify)
      ]);
    }
    return markdownLibrariesPromise;
  }

  function supplementalHighlightAsset(language) {
    switch (language.toLowerCase()) {
      case "powershell":
      case "ps1":
        return { language: "powershell", path: "/assets/highlight-powershell.min.js" };
      case "dos":
      case "bat":
      case "batch":
      case "cmd":
        return { language: "dos", path: "/assets/highlight-dos.min.js" };
      default:
        return null;
    }
  }

  async function loadHighlightLanguages(languages) {
    const [highlighter] = await Promise.all([
      loadScriptAsset("/assets/highlight.min.js", () => window.hljs),
      loadScriptAsset("/assets/purify.min.js", () => window.DOMPurify)
    ]);
    const supplemental = new Map();
    languages.forEach(language => {
      if (highlighter.getLanguage(language)) return;
      const asset = supplementalHighlightAsset(language);
      if (asset) supplemental.set(asset.path, asset.language);
    });
    await Promise.all(Array.from(supplemental, ([path, language]) =>
      loadScriptAsset(path, () => window.hljs?.getLanguage(language))));
    return highlighter;
  }

  function sanitizedHighlight(source, language) {
    if (!window.hljs?.getLanguage(language)) return null;
    const highlighted = window.hljs.highlight(source, {
      language,
      ignoreIllegals: true
    });
    return window.DOMPurify.sanitize(highlighted.value, {
      ALLOWED_TAGS: ["span"],
      ALLOWED_ATTR: ["class"],
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      RETURN_DOM_FRAGMENT: true
    });
  }

  function highlightElement(element, language) {
    if (element.closest("[data-run-log]")) return false;
    const fragment = sanitizedHighlight(element.textContent, language);
    if (!fragment) return false;
    element.replaceChildren(fragment);
    element.classList.add("hljs");
    return true;
  }

  function fencedCodeLanguage(element) {
    const languageClass = Array.from(element.classList)
      .find(className => className.startsWith("language-"));
    if (!languageClass) return "";
    const language = languageClass.slice("language-".length);
    return /^[a-z0-9_+#.-]+$/i.test(language) ? language : "";
  }

  async function highlightMarkdownCode(root) {
    const blocks = Array.from(root.querySelectorAll("pre > code"))
      .map(element => ({ element, language: fencedCodeLanguage(element) }))
      .filter(block => block.language);
    if (blocks.length === 0) return;
    await loadHighlightLanguages(blocks.map(block => block.language));
    blocks.forEach(block => highlightElement(block.element, block.language));
  }

  function renderScriptPreview(source) {
    const language = source.dataset.highlightLanguage || "";
    const container = source.closest("pre");
    container?.setAttribute("aria-busy", "true");
    return loadHighlightLanguages([language]).then(() => {
      if (source.isConnected) highlightElement(source, language);
      container?.removeAttribute("aria-busy");
    }).catch(() => {
      container?.removeAttribute("aria-busy");
    });
  }

  function initScriptPreview() {
    const source = document.querySelector("[data-script-preview]");
    if (source) renderScriptPreview(source);
  }

  function hostMarkdownPath(reference, basePath) {
    if (!reference || reference.startsWith("#") || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(reference)) return null;
    const [withoutHash, hash = ""] = reference.split("#", 2);
    const [rawPath] = withoutHash.split("?", 1);
    let decoded;
    try { decoded = decodeURIComponent(rawPath); } catch { return null; }
    const windows = /^[a-z]:[\\/]/i.test(basePath);
    const separator = windows ? "\\" : "/";
    const absolute = windows ? /^[a-z]:[\\/]/i.test(decoded) : decoded.startsWith("/");
    const base = absolute ? decoded : `${basePath}${basePath.endsWith(separator) ? "" : separator}${decoded}`;
    const normalized = base.replaceAll(windows ? "/" : "\\", separator);
    const prefix = windows ? normalized.slice(0, 3) : separator;
    const components = normalized.slice(prefix.length).split(separator);
    const result = [];
    for (const component of components) {
      if (!component || component === ".") continue;
      if (component === "..") {
        if (result.length === 0) return null;
        result.pop();
      } else {
        result.push(component);
      }
    }
    return { path: prefix + result.join(separator), hash: hash ? `#${hash}` : "", directory: /[\\/]$/.test(rawPath) };
  }

  function hostFileRoute(endpoint, hostPath, hash = "") {
    const target = new URL(endpoint, location.origin);
    target.searchParams.set("path", hostPath);
    target.hash = hash;
    return `${target.pathname}${target.search}${target.hash}`;
  }

  function replaceExternalMarkdownImage(image, reference) {
    const replacement = document.createElement("span");
    replacement.className = "markdown-external-image";
    replacement.append(makeIcon("image"));
    const label = image.getAttribute("alt")?.trim() || reference;
    try {
      const target = new URL(reference, location.href);
      if (target.protocol === "http:" || target.protocol === "https:") {
        const link = document.createElement("a");
        link.href = target.href;
        link.rel = "noopener noreferrer";
        link.dataset.native = "";
        link.textContent = label;
        replacement.append(link);
      } else {
        replacement.append(document.createTextNode(label));
      }
    } catch {
      replacement.append(document.createTextNode(label));
    }
    image.replaceWith(replacement);
  }

  function rewriteMarkdownResources(root, baseURL) {
    root.querySelectorAll("a[href]").forEach(link => {
      const reference = link.getAttribute("href") || "";
      if (reference.startsWith("#")) return;
      const hostFile = hostMarkdownPath(reference, baseURL);
      if (hostFile) {
        const extension = hostFile.path.slice(hostFile.path.lastIndexOf(".")).toLowerCase();
        if (hostFile.directory) {
          link.href = hostFileRoute("/resources/files", hostFile.path, hostFile.hash);
        } else if (extension === ".md") {
          link.href = hostFileRoute("/resources/files/view", hostFile.path, hostFile.hash);
        } else {
          link.href = hostFileRoute("/resources/files/download", hostFile.path, hostFile.hash);
          link.dataset.native = "";
        }
        return;
      }
      try {
        const target = new URL(reference, location.href);
        if (!["http:", "https:", "mailto:"].includes(target.protocol)) {
          link.removeAttribute("href");
          return;
        }
        if (target.origin !== location.origin) link.rel = "noopener noreferrer";
      } catch {
        link.removeAttribute("href");
      }
    });

    root.querySelectorAll("img").forEach(image => {
      const reference = image.getAttribute("src") || "";
      const hostFile = hostMarkdownPath(reference, baseURL);
      if (hostFile) {
        image.src = hostFileRoute("/resources/files/preview", hostFile.path);
        image.loading = "lazy";
        image.decoding = "async";
        return;
      }
      try {
        const target = new URL(reference, location.href);
        if (target.origin === location.origin && ["http:", "https:"].includes(target.protocol)) {
          image.src = target.href;
          image.loading = "lazy";
          image.decoding = "async";
          return;
        }
      } catch {
        // Invalid and non-local images are replaced below.
      }
      replaceExternalMarkdownImage(image, reference);
    });
  }

  function renderMarkdownPreview(preview, source) {
    preview.setAttribute("aria-busy", "true");
    return loadMarkdownLibraries().then(async () => {
      if (!preview.isConnected || !source.isConnected) return;
      const renderer = window.markdownit({
        html: false,
        linkify: true
      });
      const fragment = window.DOMPurify.sanitize(renderer.render(source.textContent), {
        USE_PROFILES: { html: true },
        SANITIZE_NAMED_PROPS: true,
        ALLOW_DATA_ATTR: false,
        FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "option"],
        FORBID_ATTR: ["style"],
        RETURN_DOM_FRAGMENT: true
      });
      rewriteMarkdownResources(fragment, preview.dataset.markdownBase || "");
      await highlightMarkdownCode(fragment);
      if (!preview.isConnected || !source.isConnected) return;
      preview.replaceChildren(fragment);
      preview.hidden = false;
      preview.removeAttribute("aria-busy");
      source.hidden = true;
    }).catch(() => {
      preview.removeAttribute("aria-busy");
    });
  }

  function initMarkdownPreview() {
    const preview = document.querySelector("[data-markdown-preview]");
    const source = document.querySelector("[data-markdown-source]");
    if (preview && source) renderMarkdownPreview(preview, source);
  }

  function initTextPreviewPager(cleanups) {
    const root = document.querySelector("[data-text-preview-pager]");
    if (!root) return;
    const markdownPreview = root.querySelector("[data-markdown-preview]");
    const source = root.querySelector("[data-markdown-source],[data-script-preview],[data-plain-text-preview]");
    const status = root.querySelector("[data-text-preview-status]");
    if (!source) return;
    let content = source.textContent || "";
    let nextOffset = root.dataset.textPreviewNext || "";
    let version = root.dataset.textPreviewVersion || "";
    let hasMore = root.dataset.textPreviewHasMore === "true";
    let loading = false;
    let disposed = false;

    const render = async () => {
      source.textContent = content;
      if (source.matches("[data-script-preview]")) await renderScriptPreview(source);
      if (markdownPreview) await renderMarkdownPreview(markdownPreview, source);
    };
    const nearEnd = () => {
      const documentBottom = document.documentElement.scrollHeight - window.scrollY - window.innerHeight;
      const surface = markdownPreview && !markdownPreview.hidden ? markdownPreview : source.closest("pre") || source;
      const surfaceBottom = surface.scrollHeight - surface.scrollTop - surface.clientHeight;
      const surfaceScrollable = surface.scrollHeight > surface.clientHeight + 1;
      return documentBottom < 480 || surfaceScrollable && surfaceBottom < 240;
    };
    const loadMore = async () => {
      if (disposed || loading || !hasMore || !nextOffset) return;
      loading = true;
      if (status) {
        status.hidden = false;
        status.dataset.state = "loading";
      }
      try {
        const url = new URL(root.dataset.textPreviewUrl, location.href);
        url.searchParams.set("offset", nextOffset);
        url.searchParams.set("version", version);
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
        const page = await response.json();
        content += page.content || "";
        nextOffset = page.nextOffset || "";
        version = page.version || version;
        hasMore = Boolean(page.hasMore);
        await render();
        if (status) status.hidden = !hasMore;
      } catch (error) {
        hasMore = false;
        if (status) {
          status.hidden = false;
          status.dataset.state = "error";
          status.textContent = error.message;
        }
      } finally {
        loading = false;
        if (!disposed && hasMore && nearEnd()) requestAnimationFrame(loadMore);
      }
    };
    const onScroll = () => { if (nearEnd()) loadMore(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    const surface = source.closest("pre");
    surface?.addEventListener("scroll", onScroll, { passive: true });
    if (hasMore && nearEnd()) requestAnimationFrame(loadMore);
    cleanups.push(() => {
      disposed = true;
      window.removeEventListener("scroll", onScroll);
      surface?.removeEventListener("scroll", onScroll);
    });
  }

  function setSidebar(open) {
    document.body.classList.toggle("sidebar-open", open);
    document.querySelector("[data-sidebar-toggle]")?.setAttribute("aria-expanded", String(open));
    const scrim = document.querySelector(".sidebar-scrim");
    if (scrim) scrim.hidden = !open;
  }

  function replaceIconHost(host, name) {
    if (!host) return;
    host.querySelector("svg")?.remove();
    host.dataset.lucide = name;
    delete host.dataset.iconReady;
    renderIcons(host.parentElement || document);
  }

  function readSidebarCollapsed() {
    try { return localStorage.getItem(sidebarCollapsedKey) === "true"; }
    catch { return false; }
  }

  function applySidebarCollapsed(collapsed, persist = false) {
    document.body.classList.toggle("sidebar-collapsed", collapsed);
    const control = document.querySelector("[data-sidebar-collapse]");
    if (control) {
      const label = collapsed ? control.dataset.collapsedLabel : control.dataset.expandedLabel;
      control.setAttribute("aria-expanded", String(!collapsed));
      control.setAttribute("aria-label", label || "");
      control.title = label || "";
      replaceIconHost(control.querySelector("[data-sidebar-collapse-icon]"), collapsed ? "panel-left-open" : "panel-left-close");
    }
    if (persist) {
      try { localStorage.setItem(sidebarCollapsedKey, String(collapsed)); } catch { /* preference remains in memory */ }
    }
  }

  function isNativeLink(link, destination) {
    return link.hasAttribute("data-native") || link.hasAttribute("download") ||
      link.target === "_blank" || destination.origin !== location.origin ||
      destination.hash || destination.pathname.startsWith("/assets/") ||
      destination.pathname.endsWith(".csv");
  }

  async function fetchWithStepUp(url, options = {}, returnFocus = null) {
    const headers = new Headers(options.headers || {});
    headers.set("X-ScriptBoard-Step-Up", "dialog");
    const requestOptions = { credentials: "same-origin", ...options, headers };
    let response = await fetch(url, requestOptions);
    if (response.status !== 428) return response;
    let challenge;
    try { challenge = await response.clone().json(); }
    catch { return response; }
    const verified = await window.ScriptBoardShowStepUp?.(challenge, returnFocus);
    if (!verified) throw new StepUpCancelledError();
    response = await fetch(url, requestOptions);
    return response;
  }
	window.ScriptBoardFetchWithStepUp = fetchWithStepUp;

  async function fetchDocument(url, options = {}) {
    const { stepUpReturnFocus = null, ...requestOptions } = options;
    const response = await fetchWithStepUp(url, {
      credentials: "same-origin",
      ...requestOptions,
      headers: { "X-ScriptBoard-Navigation": "pjax", "Accept": "text/html", ...(requestOptions.headers || {}) }
    }, stepUpReturnFocus);
    const type = response.headers.get("content-type") || "";
    if (!type.includes("text/html")) return { response, document: null, text: await response.text() };
    const text = await response.text();
    return { response, document: new DOMParser().parseFromString(text, "text/html") };
  }

  async function refreshShellNavigation(responseDocument = null) {
    let nextNavigation = responseDocument?.querySelector(".sidebar-nav");
    if (!nextNavigation) {
      try {
        const response = await fetch(location.href, { credentials: "same-origin", headers: { "Accept": "text/html" } });
        if (!response.ok) return;
        nextNavigation = new DOMParser().parseFromString(await response.text(), "text/html").querySelector(".sidebar-nav");
      } catch {
        return;
      }
    }
    const currentNavigation = document.querySelector(".sidebar-nav");
    if (currentNavigation && nextNavigation) currentNavigation.replaceWith(document.importNode(nextNavigation, true));
  }

  function uploadDocument(url, data, form, files) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", url);
      request.withCredentials = true;
      request.setRequestHeader("X-ScriptBoard-Navigation", "pjax");
      request.setRequestHeader("Accept", "text/html");
      const totalFileBytes = files.reduce((sum, file) => sum + file.size, 0);
      const publishProgress = event => {
        const ratio = event.lengthComputable && event.total ? Math.min(1, event.loaded / event.total) : 0;
        const transferred = ratio * totalFileBytes;
        let boundary = 0;
        let currentIndex = Math.max(0, files.length - 1);
        for (let index = 0; index < files.length; index += 1) {
          boundary += files[index].size;
          if (transferred <= boundary) { currentIndex = index; break; }
        }
        form.dispatchEvent(new CustomEvent("file-upload-progress", { detail: {
          phase: "uploading", loaded: event.loaded, total: event.total,
          percent: Math.round(ratio * 100), index: currentIndex + 1,
          count: files.length, name: files[currentIndex]?.name || "",
        } }));
      };
      request.upload.addEventListener("progress", publishProgress);
      request.upload.addEventListener("load", () => form.dispatchEvent(new CustomEvent("file-upload-progress", {
        detail: { phase: "committing", percent: 100, count: files.length },
      })));
      request.addEventListener("error", reject);
      request.addEventListener("abort", reject);
      request.addEventListener("load", () => {
        const headers = new Headers({ "Content-Type": request.getResponseHeader("Content-Type") || "text/plain" });
        const response = new Response(request.responseText, { status: request.status, statusText: request.statusText, headers });
        const type = headers.get("Content-Type") || "";
        const document = type.includes("text/html") ? new DOMParser().parseFromString(request.responseText, "text/html") : null;
        resolve({ response, document, text: document ? undefined : request.responseText });
      });
      request.send(data);
    });
  }

  function closeServerErrorDialog(restoreFocus = true) {
    const state = activeServerErrorDialog;
    if (!state) return;
    activeServerErrorDialog = null;
    if (state.dialog.open) state.dialog.close();
    state.dialog.remove();
    if (restoreFocus && state.returnFocus instanceof HTMLElement && state.returnFocus.isConnected) {
      const returnFocus = state.returnFocus;
      // Chromium can finish its native <dialog> focus restoration after
      // close() returns and overwrite a synchronous focus() call. Restore on
      // the next frame so the initiating control reliably wins that race.
      requestAnimationFrame(() => {
        if (returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
      });
    }
  }

  function showServerError(result, options = {}) {
    const status = Number(result?.response?.status || 0);
    const minimumStatus = options.includeClientErrors ? 400 : 500;
    const isHTTPFailure = status >= minimumStatus && status <= 599;
    if (!isHTTPFailure && options.force !== true) return false;
    closeServerErrorDialog(false);

    const source = result.document;
    const title = source?.querySelector(".error-page h1")?.textContent.trim() ||
      (locale() === "zh-CN" ? "操作未完成" : "Operation not completed");
    const summary = source?.querySelector(".error-page .page-error")?.textContent.trim() ||
      result?.text?.trim() || options.fallbackMessage ||
      (options.method === "POST" ? words().submitFailed : words().loadFailed);
    const technical = source?.querySelector(".error-page .ledger-disclosure .disclosure-body")?.textContent.trim() || "";
    const destination = new URL(options.url || result.response.url || location.href, location.href);
    const method = String(options.method || "GET").toUpperCase();
    const returnFocus = options.returnFocus || document.activeElement;
    const requestDetails = `${method} ${destination.pathname}`;
    const copyDetailsText = [
      title,
      summary,
      `HTTP: ${status >= 400 ? status : "—"}`,
      `${words().serverErrorRequest}: ${requestDetails}`,
      ...(technical ? [`${words().serverErrorDetails}:`, technical] : []),
    ].join("\n");

    const dialog = document.createElement("dialog");
    dialog.className = "server-error-dialog";
    dialog.setAttribute("aria-labelledby", "server-error-dialog-title");
    dialog.setAttribute("aria-describedby", "server-error-dialog-summary");

    const sheet = document.createElement("section");
    sheet.className = "server-error-sheet";
    const header = document.createElement("header");
    const mark = document.createElement("span");
    mark.className = "server-error-mark";
    mark.append(makeIcon("triangle-alert"));
    const heading = document.createElement("div");
    const titleElement = document.createElement("h2");
    titleElement.id = "server-error-dialog-title";
    titleElement.textContent = title;
    const summaryElement = document.createElement("p");
    summaryElement.id = "server-error-dialog-summary";
    summaryElement.textContent = summary;
    heading.append(titleElement, summaryElement);
    const close = document.createElement("button");
    close.className = "icon-button icon-button--quiet";
    close.type = "button";
    close.setAttribute("aria-label", words().serverErrorClose);
    close.append(makeIcon("x"));
    const headerActions = document.createElement("div");
    headerActions.className = "server-error-header-actions";
    const copyDetails = document.createElement("button");
    copyDetails.className = "icon-button icon-button--quiet icon-tooltip";
    copyDetails.type = "button";
    copyDetails.setAttribute("aria-label", words().serverErrorCopyDetails);
    copyDetails.setAttribute("data-tooltip", words().serverErrorCopyDetails);
    copyDetails.append(makeIcon("copy"));
    headerActions.append(copyDetails, close);
    header.append(mark, heading, headerActions);

    const facts = document.createElement("dl");
    const statusFact = document.createElement("div");
    const statusLabel = document.createElement("dt");
    statusLabel.textContent = "HTTP";
    const statusValue = document.createElement("dd");
    statusValue.textContent = status >= 400 ? String(status) : "—";
    statusFact.append(statusLabel, statusValue);
    const requestFact = document.createElement("div");
    const requestLabel = document.createElement("dt");
    requestLabel.textContent = words().serverErrorRequest;
    const requestValue = document.createElement("dd");
    const requestCode = document.createElement("code");
    requestCode.textContent = requestDetails;
    requestValue.append(requestCode);
    requestFact.append(requestLabel, requestValue);
    facts.append(statusFact, requestFact);

    if (technical) {
      const details = document.createElement("details");
      const detailsSummary = document.createElement("summary");
      detailsSummary.append(makeIcon("chevron-right"), document.createTextNode(words().serverErrorDetails));
      const detailBody = document.createElement("pre");
      detailBody.textContent = technical;
      details.append(detailsSummary, detailBody);
      sheet.append(header, facts, details);
    } else {
      sheet.append(header, facts);
    }

    const footer = document.createElement("footer");
    const note = document.createElement("span");
    note.className = "server-error-note";
    note.append(makeIcon(method === "GET" ? "map-pin" : "shield-check"), document.createTextNode(
      method === "GET" ? words().serverErrorPreserved : words().serverErrorNoResubmit,
    ));
    const actions = document.createElement("div");
    const closeAction = document.createElement("button");
    closeAction.className = "button";
    closeAction.type = "button";
    closeAction.textContent = words().serverErrorClose;
    actions.append(closeAction);
    if (typeof options.retry === "function") {
      const retry = document.createElement("button");
      retry.className = "button button--primary";
      retry.type = "button";
      retry.append(makeIcon(options.retryIcon || "rotate-ccw"), document.createTextNode(options.retryLabel || words().serverErrorRetry));
      retry.addEventListener("click", () => {
        closeServerErrorDialog(false);
        options.retry();
      });
      actions.append(retry);
    }
    footer.append(note, actions);
    sheet.append(footer);
    dialog.append(sheet);
    document.body.append(dialog);

    const dismiss = () => closeServerErrorDialog(true);
    copyDetails.addEventListener("click", async () => {
      if (copyDetails.getAttribute("aria-busy") === "true") return;
      copyDetails.setAttribute("aria-busy", "true");
      try {
        await copyTextToClipboard(copyDetailsText);
        copyDetails.setAttribute("aria-label", words().serverErrorDetailsCopied);
        copyDetails.setAttribute("data-tooltip", words().serverErrorDetailsCopied);
        copyDetails.replaceChildren(makeIcon("check"));
      } catch {
        copyDetails.setAttribute("aria-label", words().serverErrorDetailsCopyFailed);
        copyDetails.setAttribute("data-tooltip", words().serverErrorDetailsCopyFailed);
        copyDetails.replaceChildren(makeIcon("triangle-alert"));
      } finally {
        copyDetails.removeAttribute("aria-busy");
      }
    });
    dialog.addEventListener("copy", event => {
      const selection = document.getSelection();
      if (!event.clipboardData || !selection || selection.isCollapsed || !dialog.contains(selection.anchorNode)) return;
      // 修复手动框选错误弹窗时把关闭按钮和 SVG 碎片一并复制的问题，统一输出结构化详情。
      event.preventDefault();
      event.clipboardData.setData("text/plain", copyDetailsText);
    });
    close.addEventListener("click", dismiss);
    closeAction.addEventListener("click", dismiss);
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      dismiss();
    });
    activeServerErrorDialog = { dialog, returnFocus };
    dialog.showModal();
    close.focus();
    return true;
  }

  function closeActionDialog(result = false, restoreFocus = true) {
    const state = activeActionDialog;
    if (!state) return;
    activeActionDialog = null;
    if (state.dialog.open) state.dialog.close();
    state.dialog.remove();
    state.resolve(Boolean(result));
    if (restoreFocus && state.returnFocus instanceof HTMLElement && state.returnFocus.isConnected) {
      requestAnimationFrame(() => state.returnFocus?.isConnected && state.returnFocus.focus({ preventScroll: true }));
    }
  }

  function showActionDialog(options = {}) {
    closeActionDialog(false, false);
    const title = String(options.title || words().confirmTitle);
    const message = String(options.message || words().confirmDescription);
    const closeOnly = options.closeOnly === true;
    const dangerous = options.dangerous === true;
    const returnFocus = options.returnFocus || document.activeElement;

    return new Promise(resolve => {
      const dialog = document.createElement("dialog");
      const identity = `action-dialog-${Date.now()}`;
      dialog.className = `action-dialog${dangerous ? " action-dialog--danger" : ""}`;
      dialog.setAttribute("aria-labelledby", `${identity}-title`);
      dialog.setAttribute("aria-describedby", `${identity}-message`);

      const sheet = document.createElement("section");
      sheet.className = "action-dialog__sheet";
      const header = document.createElement("header");
      const mark = document.createElement("span");
      mark.className = "action-dialog__mark";
      mark.append(makeIcon(dangerous ? "triangle-alert" : "shield-check"));
      const copy = document.createElement("div");
      const heading = document.createElement("h2");
      heading.id = `${identity}-title`;
      heading.textContent = title;
      const description = document.createElement("p");
      description.id = `${identity}-message`;
      description.textContent = message;
      copy.append(heading, description);
      const close = document.createElement("button");
      close.className = "icon-button icon-button--quiet";
      close.type = "button";
      close.setAttribute("aria-label", words().serverErrorClose);
      close.append(makeIcon("x"));
      header.append(mark, copy, close);

      const footer = document.createElement("footer");
      if (!closeOnly) {
        const cancel = document.createElement("button");
        cancel.className = "button button--quiet";
        cancel.type = "button";
        cancel.textContent = options.cancelLabel || words().confirmCancel;
        cancel.addEventListener("click", () => closeActionDialog(false));
        footer.append(cancel);
      }
      const confirm = document.createElement("button");
      confirm.className = dangerous ? "button button--danger" : "button button--primary";
      confirm.type = "button";
      confirm.textContent = options.confirmLabel || (closeOnly ? words().serverErrorClose : words().confirmAction);
      confirm.addEventListener("click", () => {
        if (typeof options.validate === "function" && !options.validate()) return;
        closeActionDialog(true, closeOnly);
      });
      footer.append(confirm);

      sheet.append(header);
      if (options.content instanceof HTMLElement) {
        sheet.append(options.content);
        options.content.addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) { event.preventDefault(); confirm.click(); } });
      }
      sheet.append(footer);
      dialog.append(sheet);
      document.body.append(dialog);
      close.addEventListener("click", () => closeActionDialog(false));
      dialog.addEventListener("cancel", event => {
        event.preventDefault();
        closeActionDialog(false);
      });
      dialog.addEventListener("click", event => {
        if (event.target === dialog) closeActionDialog(false);
      });
      activeActionDialog = { dialog, resolve, returnFocus };
      dialog.showModal();
      (options.initialFocus instanceof HTMLElement ? options.initialFocus : closeOnly ? confirm : close).focus();
    });
  }

  window.ScriptBoardActionDialog = showActionDialog;

  function confirmationLabel(submitter) {
    return submitter?.getAttribute("aria-label")?.trim() || submitter?.textContent?.trim() || words().confirmAction;
  }

  function formActionURL(form, submitter) {
    const configured = submitter?.hasAttribute("formaction")
      ? submitter.getAttribute("formaction")
      : form.getAttribute("action");
    return new URL(configured || location.href, location.href).href;
  }

  function confirmationIsDangerous(form, submitter) {
    const action = new URL(formActionURL(form, submitter)).pathname;
    return Boolean(submitter?.matches(".button--danger,.danger-action") || /\/(delete|purge|discard|remove|stop)(\/|$)/.test(action));
  }

  function confirmFormSubmission(event, form, submitter) {
    const message = form.dataset.confirm || form.dataset.kubernetesConfirm;
    if (!message) return false;
    if (form.dataset.actionDialogConfirmed === "true") {
      delete form.dataset.actionDialogConfirmed;
      return false;
    }
    event.preventDefault();
    showActionDialog({
      message,
      confirmLabel: confirmationLabel(submitter),
      dangerous: confirmationIsDangerous(form, submitter),
      returnFocus: submitter || document.activeElement,
    }).then(confirmed => {
      if (!confirmed || !form.isConnected) return;
      if (form.hasAttribute("data-container-operation") && !form.elements.confirmed) {
        const value = document.createElement("input");
        value.type = "hidden";
        value.name = "confirmed";
        value.value = "yes";
        form.append(value);
      }
      form.dataset.actionDialogConfirmed = "true";
      form.requestSubmit(submitter instanceof HTMLElement && submitter.isConnected ? submitter : undefined);
    });
    return true;
  }

  function navigationOwnsPath(linkPath, path) {
    if (linkPath === "/monitor") return path === "/monitor";
    if (linkPath === "/resources/files") {
      return path === "/resources/files" || path === "/resources/trash";
    }
    return path === linkPath || path.startsWith(`${linkPath}/`);
  }

  function mainNavigationLink(url, exact = false) {
    const path = new URL(url, location.href).pathname;
    return Array.from(document.querySelectorAll(".sidebar-nav a[href]")).find(link => {
      const linkPath = new URL(link.href, location.href).pathname;
      return exact ? linkPath === path : navigationOwnsPath(linkPath, path);
    }) || null;
  }

  function navigationTitle(link) {
    const label = link?.querySelector("span:last-child")?.textContent.trim();
    return label ? `${label} · ScriptBoard` : document.title;
  }

  function updateShellLocation(url) {
    const destination = new URL(url, location.href);
    const current = mainNavigationLink(destination.href);
    document.querySelectorAll(".sidebar-nav a[aria-current='page']").forEach(link => link.removeAttribute("aria-current"));
    current?.setAttribute("aria-current", "page");

    const settings = document.querySelector('.sidebar-utilities a[href="/settings/account"]');
    if (settings) {
      if (destination.pathname.startsWith("/settings/")) settings.setAttribute("aria-current", "page");
      else settings.removeAttribute("aria-current");
    }
    const returnTo = document.querySelector('form[action="/settings/locale"] input[name="return_to"]');
    if (returnTo) returnTo.value = `${destination.pathname}${destination.search}${destination.hash}`;
  }

  function isDeferredDataURL(url) {
    const path = new URL(url, location.href).pathname;
    if (path === "/monitor/security") return true;
    if (path === "/resources/variables" ||
        path === "/config/quick-runs" ||
        path === "/config/schedules" ||
        path === "/history/runs" ||
        path === "/monitor/runs" ||
        path === "/history/audit" ||
        path === "/resources/trash") {
      return true;
    }
    return path === "/resources/files";
  }

  function createDeferredDataFailure(url, title) {
    const content = document.createElement("div");
    content.className = "data-load-state data-load-state--error";
    content.dataset.deferredState = "error";
    content.setAttribute("role", "alert");
    const icon = document.createElement("span");
    icon.className = "data-load-state__icon";
    icon.dataset.lucide = "triangle-alert";
    const heading = document.createElement("h2");
    heading.textContent = words().loadFailed;
    const retry = document.createElement("button");
    retry.className = "button button--primary";
    retry.type = "button";
    const retryIcon = document.createElement("span");
    retryIcon.dataset.lucide = "rotate-ccw";
    const retryLabel = document.createElement("span");
    retryLabel.textContent = words().retry;
    retry.append(retryIcon, retryLabel);
    retry.addEventListener("click", () => navigate(url, false, { deferredData: true, title }));
    content.append(icon, heading, retry);
    renderIcons(content);
    return content;
  }

  function showDeferredDataFailure(url, title) {
    const currentRegion = document.querySelector("[data-deferred-region]");
    if (!currentRegion) return false;
    cleanupPage();
    currentRegion.replaceChildren(createDeferredDataFailure(url, title));
    initPage();
    return true;
  }

  function setTaskLinkBusy(link, busy) {
    if (!link) return;
    link.toggleAttribute("aria-busy", busy);
    if (busy) {
      link.setAttribute("aria-disabled", "true");
    } else {
      link.removeAttribute("aria-disabled");
    }
  }

  function setNavigationProgress(busy) {
    const progress = document.querySelector("[data-navigation-progress]");
    if (!progress) return;
    progress.hidden = !busy;
    progress.toggleAttribute("aria-busy", busy);
  }

  function cancelTaskPanelRequest() {
    const request = taskPanelRequest;
    if (!request) return;
    taskPanelRequest = null;
    request.controller.abort();
    setTaskLinkBusy(request.trigger, false);
  }

  function syncPageTheme(nextDocument) {
    const pageThemes = ["custom-dashboard-admin", "custom-dashboard-public", "custom-dashboard-monitor"];
    pageThemes.forEach(className => document.body.classList.toggle(className, nextDocument.body.classList.contains(className)));
  }

  function databaseRegionSelector(source, destination) {
	if (source?.closest?.("[data-custom-tabs-page]") && destination.pathname === "/config/custom-tabs") return "[data-custom-tabs-page]";
    if (!source?.closest?.("[data-database-workspace]") || destination.pathname !== "/resources/databases") return "";
    if (source.closest(".database-detail")) return ".database-detail";
    if (source.closest("[data-mysql-instances-region]")) return "[data-mysql-instances-region]";
    if (source.closest(".database-page-heading")) return ".database-page-heading";
    return "[data-mysql-instances-region]";
  }

  async function navigate(url, push = true, options = {}) {
    closeFileConflictDialog();
    cancelTaskPanelRequest();
    navigationRequest?.controller.abort();
    const request = {
      sequence: ++navigationSequence,
      controller: new AbortController(),
    };
    const cancelFromCaller = () => request.controller.abort();
    options.signal?.addEventListener("abort", cancelFromCaller, { once: true });
    if (options.signal?.aborted) cancelFromCaller();
    navigationRequest = request;
    navigationBusy = true;
    const regionSelector = options.regionSelector || "";
    const initialRegion = regionSelector ? document.querySelector(regionSelector) : null;
    const partialNavigation = Boolean(regionSelector && initialRegion);
    if (partialNavigation) initialRegion.setAttribute("aria-busy", "true");
    else document.documentElement.setAttribute("aria-busy", "true");
    if (partialNavigation) setNavigationProgress(false);
    else setNavigationProgress(true);
    const deferredData = options.deferredData ?? isDeferredDataURL(url);
    const immediate = deferredData && options.immediate === true;
    const title = options.title || navigationTitle(mainNavigationLink(url));
    const previousScrollY = window.scrollY;
    const returnFocus = options.returnFocus || document.activeElement;
    let shellCommitted = false;
    if (immediate) {
      if (push) history.pushState({ pjax: true }, "", url);
      document.title = title;
      updateShellLocation(url);
      setSidebar(false);
      window.scrollTo({ top: options.preserveScroll ? previousScrollY : 0, behavior: "auto" });
    }
    try {
      const result = await fetchDocument(url, {
        signal: request.controller.signal,
        headers: deferredData ? { "X-ScriptBoard-Data": "shell" } : {},
      });
      if (navigationRequest !== request || request.sequence !== navigationSequence) return;
      const responseURL = new URL(result.response.url || url, location.href);
      if (responseURL.pathname === "/login") {
        location.assign(result.response.url || url);
        return;
      }
      if (!result.response.ok) {
        if (showServerError(result, {
          url, method: "GET", returnFocus,
          includeClientErrors: true,
          retry: () => navigate(url, push, { ...options, signal: undefined, returnFocus }),
        })) return;
        return;
      }
      if (!result.document) {
        showServerError(result, {
          url, method: "GET", returnFocus, force: true,
          retry: () => navigate(url, push, { ...options, signal: undefined, returnFocus }),
        });
        return;
      }
      const nextMain = regionSelector ? result.document.querySelector(regionSelector) : result.document.querySelector("main");
      const currentMain = partialNavigation && initialRegion.isConnected
        ? initialRegion
        : (regionSelector ? document.querySelector(regionSelector) : document.querySelector("main"));
      if (!nextMain || !currentMain) {
        showServerError(result, {
          url, method: "GET", returnFocus, force: true,
          retry: () => navigate(url, push, { ...options, signal: undefined, returnFocus }),
        });
        return;
      }
      // Flush personal edits before PJAX removes their page, including history navigation.
      const workbench = document.querySelector('[data-workbench]');
      if (workbench?.workbenchBeforeLeave && !await workbench.workbenchBeforeLeave()) {
        history.replaceState({ pjax: true }, '', '/resources/workbench');
        return;
      }
      if (navigationRequest !== request || request.sequence !== navigationSequence) return;
      // Detach before page disposal: closing a committed jump must not abort its navigation.
      if (request.controller.signal.aborted) return;
      options.signal?.removeEventListener("abort", cancelFromCaller);
      cleanupPage();
      syncPageTheme(result.document);
      // 标记已发生 pjax 交换：入场动画只在首次完整加载播放，页签/同页操作不再整页重放。
      document.documentElement.setAttribute("data-pjax-swapped", "");
      currentMain.replaceWith(document.importNode(nextMain, true));
      document.title = result.document.title;
      document.documentElement.lang = result.document.documentElement.lang || document.documentElement.lang;
      if (deferredData) {
        shellCommitted = true;
        if (immediate && location.href !== result.response.url) {
          history.replaceState({ pjax: true }, "", result.response.url);
        }
      } else if (push) {
        history.pushState({ pjax: true, regionSelector: partialNavigation ? regionSelector : "" }, "", result.response.url);
      }
      updateShellLocation(result.response.url);
      setSidebar(false);
      window.scrollTo({ top: partialNavigation || options.preserveScroll ? previousScrollY : 0, behavior: "auto" });
      initPage({
        // Fix: the deferred data pass performs a second cleanup; do not expose
        // Quick access during the shell pass or that cleanup can close its editor.
        deferFileQuickAccess: deferredData,
        deferFileJump: deferredData,
      });

      if (deferredData) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (navigationRequest !== request || request.sequence !== navigationSequence) return;
        const dataResult = await fetchDocument(result.response.url || url, { signal: request.controller.signal });
        if (navigationRequest !== request || request.sequence !== navigationSequence) return;
        const dataResponseURL = new URL(dataResult.response.url || url, location.href);
        if (dataResponseURL.pathname === "/login") {
          location.assign(dataResult.response.url || url);
          return;
        }
        if (!dataResult.response.ok) {
          if (showServerError(dataResult, {
            url, method: "GET", returnFocus,
            includeClientErrors: true,
            retry: () => navigate(url, false, { ...options, signal: undefined, deferredData: true, returnFocus }),
          })) {
            showDeferredDataFailure(url, title);
            return;
          }
          showDeferredDataFailure(url, title);
          return;
        }
        if (!dataResult.document) {
          showServerError(dataResult, {
            url, method: "GET", returnFocus, force: true,
            retry: () => navigate(url, false, { ...options, signal: undefined, deferredData: true, returnFocus }),
          });
          showDeferredDataFailure(url, title);
          return;
        }
        const nextRegion = dataResult.document.querySelector("[data-deferred-region]");
        const currentRegion = document.querySelector("[data-deferred-region]");
        if (!nextRegion || !currentRegion) {
          showServerError(dataResult, {
            url, method: "GET", returnFocus, force: true,
            retry: () => navigate(url, false, { ...options, signal: undefined, deferredData: true, returnFocus }),
          });
          showDeferredDataFailure(url, title);
          return;
        }
        cleanupPage();
        currentRegion.replaceWith(document.importNode(nextRegion, true));
        document.title = dataResult.document.title;
        document.documentElement.lang = dataResult.document.documentElement.lang || document.documentElement.lang;
        if (!immediate && push) {
          history.pushState({ pjax: true }, "", dataResult.response.url);
        } else if (location.href !== dataResult.response.url) {
          history.replaceState({ pjax: true }, "", dataResult.response.url);
        }
        updateShellLocation(dataResult.response.url);
        initPage();
      }

      if (options.focusSelector) {
        const focusTarget = document.querySelector(options.focusSelector);
        focusTarget?.focus();
        if (focusTarget instanceof HTMLInputElement && ["text", "search", "tel", "url", "password"].includes(focusTarget.type)) {
          const end = focusTarget.value.length;
          focusTarget.setSelectionRange(end, end);
        }
      }
    } catch (error) {
      if (error?.name === "AbortError" || navigationRequest !== request) return;
      if (shellCommitted) {
        showDeferredDataFailure(url, title);
      } else {
        showServerError({ response: { status: 0, url }, text: words().loadFailed }, {
          url, method: "GET", returnFocus, force: true,
          retry: () => navigate(url, push, { ...options, signal: undefined, returnFocus }),
        });
      }
    } finally {
      options.signal?.removeEventListener("abort", cancelFromCaller);
      if (navigationRequest === request) {
        navigationRequest = null;
        navigationBusy = false;
        document.documentElement.removeAttribute("aria-busy");
        if (regionSelector) document.querySelector(regionSelector)?.removeAttribute("aria-busy");
        setNavigationProgress(false);
      }
    }
  }

  function initTaskPanelMain(main, cleanups) {
    initDisplaySettings(cleanups, main);
    initEmbeddingSettings(main, cleanups);
    renderIcons(main);
    localizeTimes(main);
    initDirectoryPickers(main, cleanups);
    initQuickCreateDefaults(main, cleanups);
    initScheduleCron(cleanups, main);
    const quickRunReorder = main.matches("[data-quick-run-reorder-url]") ? main : main.querySelector("[data-quick-run-reorder-url]");
    if (quickRunReorder) cleanups.push(initQuickRunReordering(quickRunReorder));
    initExternalEntryForm(main, cleanups);
	initVariableForm(main, cleanups);
	initFilePermissionsForm(main, cleanups);
	initCopyControls(main, cleanups);
    const websiteForm = main.querySelector("[data-website-monitor-form]");
    if (websiteForm) cleanups.push(initWebsiteMonitorForm(websiteForm));
    const websiteMonitoring = main.matches("[data-website-monitoring],[data-website-detail]")
      ? main
      : main.querySelector("[data-website-monitoring],[data-website-detail]");
    if (websiteMonitoring) cleanups.push(initWebsiteMonitoring(websiteMonitoring));
    const websiteNginx = main.matches("[data-website-nginx]")
      ? main
      : main.querySelector("[data-website-nginx]");
    if (websiteNginx) cleanups.push(initWebsiteNginx(websiteNginx));
    const websiteConfigTransfer = main.matches("[data-website-config-transfer]")
      ? main
      : main.querySelector("[data-website-config-transfer]");
    if (websiteConfigTransfer) cleanups.push(initWebsiteConfigTransfer(websiteConfigTransfer));
  }

  function initFilePermissionsForm(root = document, cleanups = []) {
    const form = root.querySelector("[data-file-permissions-form]");
    if (!form || form.dataset.permissionsReady) return;
    form.dataset.permissionsReady = "true";
    const listeners = [];
    const listen = (node, type, handler) => {
      if (!node) return;
      node.addEventListener(type, handler);
      listeners.push(() => node.removeEventListener(type, handler));
    };

    if (form.dataset.platform === "linux") {
      const inputs = [...form.querySelectorAll("[data-permission-bit]")];
      const octal = form.querySelector("[data-permission-octal]");
      const symbolic = form.querySelector("[data-permission-symbolic]");
      const refresh = () => {
        const mode = inputs.reduce((value, input) => value + (input.checked ? Number(input.dataset.permissionBit) : 0), 0);
        if (octal) octal.textContent = `0${mode.toString(8).padStart(3, "0")}`;
        if (symbolic) {
          const letters = "rwxrwxrwx";
          const bits = [256, 128, 64, 32, 16, 8, 4, 2, 1];
          symbolic.textContent = bits.map((bit, index) => mode & bit ? letters[index] : "-").join("");
        }
      };
      inputs.forEach(input => listen(input, "change", refresh));
      refresh();
    } else {
      const editor = form.querySelector("[data-permission-rule-editor]");
      const principal = form.querySelector("[data-permission-principal]");
      const rights = Object.fromEntries([...form.querySelectorAll("[data-permission-right]")].map(input => [input.dataset.permissionRight, input]));
      const remove = form.querySelector("[data-permission-remove]");
      const appliesToChildren = form.querySelector("[data-permission-children]");
      const ruleScope = form.querySelector("[data-permission-scope]");
      const selectRule = rule => {
        form.querySelectorAll("[data-permission-rule]").forEach(item => item.classList.toggle("is-selected", item === rule));
        if (principal) principal.value = rule.dataset.principal || "";
        Object.entries(rights).forEach(([name, input]) => { input.checked = rule.dataset[name] === "true"; });
        const appliesTo = rule.dataset.appliesTo || "this_item";
        if (appliesToChildren) appliesToChildren.checked = appliesTo !== "this_item";
        if (ruleScope) ruleScope.value = appliesTo === "this_item" ? "" : appliesTo;
        if (remove) remove.checked = false;
        if (editor) editor.open = true;
        principal?.focus();
      };
      form.querySelectorAll("[data-permission-rule]:not(:disabled)").forEach(rule => listen(rule, "click", () => selectRule(rule)));
      const refreshRights = event => {
        if (event?.target === rights.full && rights.full.checked) {
          [rights.modify, rights.read, rights.write, rights.execute].forEach(input => { if (input) input.checked = true; });
        }
        if (event?.target === rights.modify && rights.modify.checked) {
          [rights.read, rights.write, rights.execute].forEach(input => { if (input) input.checked = true; });
        }
        const removed = Boolean(remove?.checked);
        Object.values(rights).forEach(input => { input.disabled = removed; });
      };
      Object.values(rights).forEach(input => listen(input, "change", refreshRights));
      listen(remove, "change", refreshRights);
      refreshRights();
    }
    cleanups.push(() => listeners.forEach(dispose => dispose()));
  }

  function initExternalEntryForm(root = document, cleanups = []) {
    const form = root.querySelector("[data-external-entry-form]");
    if (!form || form.dataset.externalReady) return;
    form.dataset.externalReady = "true";
    const action = form.querySelector("[data-external-action-type]");
    const variableType = form.querySelector("[data-external-variable-type]");
    const logTargetModes = [...form.querySelectorAll("[data-external-log-target-mode]")];
    const logCustomFile = form.querySelector("[data-external-log-custom-file]");
    const logRotation = form.querySelector("[data-external-log-rotate]");
    const logRotationFields = form.querySelector("[data-external-log-rotation-fields]");
    const refresh = () => {
      form.querySelectorAll("[data-external-action-fields]").forEach(section => {
        const active = section.dataset.externalActionFields === action?.value;
        section.hidden = !active;
        section.querySelectorAll("input,select,textarea").forEach(field => field.disabled = !active);
      });
      form.querySelectorAll("[data-external-variable-fields]").forEach(section => {
        const active = action?.value === "variable" && section.dataset.externalVariableFields === variableType?.value;
        section.hidden = !active;
        section.querySelectorAll("input,select,textarea").forEach(field => field.disabled = !active);
      });
      const logActive = action?.value === "log";
      const customTarget = logTargetModes.find(field => field.checked)?.value !== "managed";
      if (logCustomFile) {
        logCustomFile.hidden = !customTarget;
        const input = logCustomFile.querySelector('input[name="log_file"]');
        if (input) {
          input.disabled = !logActive || !customTarget;
          input.required = logActive && customTarget;
        }
      }
      if (logRotationFields) {
        const rotationActive = logActive && Boolean(logRotation?.checked);
        logRotationFields.hidden = !rotationActive;
        logRotationFields.querySelectorAll("input").forEach(field => field.disabled = !rotationActive);
      }
    };
    action?.addEventListener("change", refresh);
    variableType?.addEventListener("change", refresh);
    logTargetModes.forEach(field => field.addEventListener("change", refresh));
    logRotation?.addEventListener("change", refresh);
    cleanups.push(() => action?.removeEventListener("change", refresh));
    cleanups.push(() => variableType?.removeEventListener("change", refresh));
    cleanups.push(() => logTargetModes.forEach(field => field.removeEventListener("change", refresh)));
    cleanups.push(() => logRotation?.removeEventListener("change", refresh));
    refresh();
  }

  function initVariableForm(root = document, cleanups = []) {
    const form = root.querySelector("[data-variable-form]");
    if (!form || form.dataset.variableReady) return;
    form.dataset.variableReady = "true";
    const type = form.querySelector("[data-variable-value-type]");
    const fields = [...form.querySelectorAll("[data-variable-value-field]")];
    const versionHint = form.querySelector("[data-variable-version-hint]");
    const refresh = () => {
      const mode = type?.value === "text" ? "text" : type?.value === "bool" ? "bool" : "scalar";
      fields.forEach(field => {
        const active = field.dataset.variableValueField === mode;
        field.hidden = !active;
        field.querySelectorAll("input,select,textarea").forEach(control => control.disabled = !active);
      });
      if (versionHint) versionHint.hidden = type?.value !== "version";
    };
    type?.addEventListener("change", refresh);
    cleanups.push(() => type?.removeEventListener("change", refresh));
    refresh();
  }

  function initDirectoryPickers(scope, cleanups) {
    scope.querySelectorAll("[data-directory-picker]").forEach(root => {
      const input = root.querySelector('input[name="working_directory"]');
      const tree = root.querySelector("[data-directory-tree]");
      const selection = root.querySelector("[data-directory-selection]");
      if (!input || !tree || !selection) return;
      let controller = null;
      const nodes = new Map();
      const normalizePath = value => String(value || "");
      let selectedPath = normalizePath(input.value);

      const setSelected = (path, focus = false) => {
        selectedPath = normalizePath(path);
        input.value = selectedPath;
        selection.textContent = selectedPath || (root.dataset.rootLabel || "This host");
        nodes.forEach(node => node.row.setAttribute("aria-selected", String(node.path === selectedPath)));
        if (focus) nodes.get(selectedPath)?.row.focus({ preventScroll: true });
      };

      const setExpanded = (node, expanded) => {
        if (!node.loaded || node.leaf) return;
        node.row.setAttribute("aria-expanded", String(expanded));
        node.group.hidden = !expanded;
      };

      const createNode = (path, label) => {
        const item = document.createElement("li");
        item.setAttribute("role", "none");

        const row = document.createElement("button");
        row.type = "button";
        row.className = "directory-tree-picker__item";
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-selected", String(path === selectedPath));
        row.setAttribute("aria-expanded", "false");
        row.dataset.directoryPath = path;

        const chevron = document.createElement("span");
        chevron.className = "directory-tree-picker__chevron";
        chevron.dataset.lucide = "chevron-right";
        chevron.setAttribute("aria-hidden", "true");
        const folder = document.createElement("span");
        folder.dataset.lucide = path === "" ? "hard-drive" : "folder";
        folder.setAttribute("aria-hidden", "true");
        const name = document.createElement("span");
        name.textContent = label;
        const check = document.createElement("span");
        check.className = "directory-tree-picker__check";
        check.dataset.lucide = "check";
        check.setAttribute("aria-hidden", "true");
        row.append(chevron, folder, name, check);

        const group = document.createElement("ul");
        group.setAttribute("role", "group");
        group.hidden = true;
        item.append(row, group);

        const node = { path, item, row, group, loaded: false, leaf: false };
        nodes.set(path, node);
        row.addEventListener("click", () => {
          if (path) setSelected(path);
          if (!node.loaded) {
            loadNode(node, true);
            return;
          }
          setExpanded(node, row.getAttribute("aria-expanded") !== "true");
        });
        return node;
      };

      const loadNode = async (node, expand) => {
        if (node.loaded) {
          setExpanded(node, expand);
          return true;
        }
        controller?.abort();
        controller = new AbortController();
        node.row.setAttribute("aria-busy", "true");
        node.group.hidden = false;
        const loading = document.createElement("li");
        loading.className = "directory-tree-picker__status";
        loading.textContent = root.dataset.loadingLabel || "Loading directories…";
        node.group.replaceChildren(loading);
        try {
          const endpoint = new URL(root.dataset.endpoint, location.href);
          endpoint.searchParams.set("path", node.path);
          if (root.dataset.excludePath) endpoint.searchParams.set("exclude", root.dataset.excludePath);
          const response = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error(await response.text());
          const payload = await response.json();
          const directories = Array.isArray(payload.directories) ? payload.directories : [];
          node.group.replaceChildren();
          directories.forEach(directory => {
            if (!directory || typeof directory.path !== "string") return;
            node.group.append(createNode(directory.path, directory.name || directory.path).item);
          });
          node.loaded = true;
          node.leaf = directories.length === 0;
          if (node.leaf) {
            node.row.removeAttribute("aria-expanded");
            node.group.hidden = true;
          } else {
            setExpanded(node, expand);
          }
          renderIcons(node.item);
          return true;
        } catch (error) {
          if (error?.name === "AbortError") return false;
          const failure = document.createElement("li");
          failure.className = "directory-tree-picker__status";
          failure.textContent = error?.message || words().loadFailed;
          node.group.replaceChildren(failure);
          node.group.hidden = false;
          return false;
        } finally {
          node.row.removeAttribute("aria-busy");
        }
      };

      const list = document.createElement("ul");
      list.setAttribute("role", "tree");
      list.setAttribute("aria-label", tree.getAttribute("aria-label") || "");
      const rootNode = createNode("", root.dataset.rootLabel || "This host");
      list.append(rootNode.item);
      tree.replaceChildren(list);
      renderIcons(tree);
      setSelected(selectedPath);

      const revealSelection = async () => {
        let currentNode = rootNode;
        if (!await loadNode(currentNode, true)) return;
        if (!selectedPath) return;
        const comparable = value => String(value || "").replaceAll("\\", "/").replace(/\/+$/, "").toLocaleLowerCase();
        while (!nodes.has(selectedPath)) {
          const selectedKey = comparable(selectedPath);
          const candidates = [...currentNode.group.querySelectorAll(":scope > li > [data-directory-path]")]
            .map(row => nodes.get(row.dataset.directoryPath))
            .filter(Boolean);
          const nextNode = candidates.find(node => {
            const key = comparable(node.path);
            return selectedKey === key || selectedKey.startsWith(`${key}/`) || key === "";
          });
          if (!nextNode || nextNode === currentNode || !await loadNode(nextNode, true)) return;
          currentNode = nextNode;
        }
        setSelected(selectedPath, root.hasAttribute("data-autofocus"));
      };

      const onKeydown = event => {
        const row = event.target.closest('[role="treeitem"]');
        if (!row || !tree.contains(row)) return;
        const visibleRows = Array.from(tree.querySelectorAll('[role="treeitem"]')).filter(item => item.offsetParent !== null);
        const index = visibleRows.indexOf(row);
        if (event.key === "ArrowDown" && index < visibleRows.length - 1) {
          event.preventDefault();
          visibleRows[index + 1].focus();
        } else if (event.key === "ArrowUp" && index > 0) {
          event.preventDefault();
          visibleRows[index - 1].focus();
        } else if (event.key === "Home") {
          event.preventDefault();
          visibleRows[0]?.focus();
        } else if (event.key === "End") {
          event.preventDefault();
          visibleRows.at(-1)?.focus();
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          const node = nodes.get(row.dataset.directoryPath);
          if (node && !node.leaf) loadNode(node, true);
        } else if (event.key === "ArrowLeft") {
          const node = nodes.get(row.dataset.directoryPath);
          if (!node) return;
          event.preventDefault();
          if (row.getAttribute("aria-expanded") === "true") {
            setExpanded(node, false);
          } else {
            node.item.parentElement?.closest("li")?.querySelector(':scope > [role="treeitem"]')?.focus();
          }
        }
      };
      tree.addEventListener("keydown", onKeydown);
      revealSelection();
      cleanups.push(() => {
        controller?.abort();
        tree.removeEventListener("keydown", onKeydown);
      });
    });
  }

  function initQuickCreateDefaults(scope, cleanups) {
    const roots = [
      ...(scope.matches?.('[data-task-kind="quick-create"]') ? [scope] : []),
      ...scope.querySelectorAll('[data-task-kind="quick-create"]'),
    ];
    roots.forEach(root => {
      const fileName = root.querySelector('input[name="file_name"]');
      const quickName = root.querySelector("[data-quick-name]");
      if (!fileName || !quickName) return;
      let followsFileName = quickName.value.trim() === "";
      const onFileName = () => {
        if (followsFileName) quickName.value = fileName.value.trim();
      };
      const onQuickName = () => {
        followsFileName = quickName.value.trim() === "" || quickName.value === fileName.value.trim();
      };
      fileName.addEventListener("input", onFileName);
      quickName.addEventListener("input", onQuickName);
      onFileName();
      cleanups.push(() => {
        fileName.removeEventListener("input", onFileName);
        quickName.removeEventListener("input", onQuickName);
      });
    });
  }

  function removeWebsiteTaskPanelBackLink(taskMain) {
    if (!taskMain.dataset.taskKind?.startsWith("website-")) return;
    taskMain.querySelector(':scope > .website-task-heading > a[href="/monitor/websites"], .website-detail-back')?.remove();
  }

  function buildTaskPanel(main, url, push) {
    const returnFocus = taskPanelState?.returnFocus || document.activeElement;
    closeTaskPanel(false, false);
    const host = document.createElement("div");
    const cleanups = [];
    host.className = "task-panel-host";
    host.innerHTML = '<button class="task-panel-scrim" type="button"></button><section class="task-panel" role="dialog" aria-modal="true" tabindex="-1" data-task-panel><button class="task-panel-close" type="button" data-task-panel-close><span data-lucide="x" aria-hidden="true"></span></button></section>';
    const closeLabel = main.dataset.taskCloseLabel || words().loadFailed;
    host.querySelector(".task-panel-scrim").setAttribute("aria-label", closeLabel);
    const outerClose = host.querySelector(".task-panel-close");
    outerClose.setAttribute("aria-label", closeLabel);
    const panel = host.querySelector(".task-panel");
    if (main.dataset.taskKind) panel.classList.add(`task-panel--${main.dataset.taskKind}`);
    const panelMain = document.importNode(main, true);
    const innerClose = panelMain.querySelector(".task-sheet > header > .icon-button");
    innerClose?.remove();
    removeWebsiteTaskPanelBackLink(panelMain);
    const heading = panelMain.querySelector("h1");
    if (heading) {
      heading.id ||= `task-panel-heading-${Date.now()}`;
      panel.setAttribute("aria-labelledby", heading.id);
    }
    panel.append(panelMain);
    document.body.append(host);
    document.body.classList.add("has-task-panel");
    const background = [...document.body.children]
      .filter(child => child !== host && child instanceof HTMLElement)
      .map(child => ({
        child,
        inert: child.inert,
        ariaHidden: child.getAttribute("aria-hidden"),
      }));
    taskPanelState = { host, returnURL: location.href, taskURL: url, cleanups, background, returnFocus };
    if (push) {
      history.pushState(
        { task: true, returnURL: taskPanelState.returnURL, taskURL: taskPanelState.taskURL },
        "",
        taskPanelState.returnURL,
      );
    }
    requestAnimationFrame(() => host.classList.add("is-open"));
    outerClose.focus();
    background.forEach(({ child }) => {
      child.inert = true;
      child.setAttribute("aria-hidden", "true");
    });
    renderIcons(outerClose);
    initTaskPanelMain(panelMain, cleanups);
  }

  async function refreshTaskPanelMain(url, expectedKind, preferredFocusKey = "") {
    const state = taskPanelState;
    const panel = state?.host.querySelector("[data-task-panel]");
    const currentMain = panel?.querySelector("main[data-task-page]");
    if (!state || !panel || !currentMain || (expectedKind && currentMain.dataset.taskKind !== expectedKind)) return null;

    const currentScroller = currentMain.querySelector("[data-website-detail-scroll]") || panel;
    const scrollTop = currentScroller.scrollTop;
    const focused = document.activeElement;
    const focusKey = preferredFocusKey || (focused instanceof HTMLElement && currentMain.contains(focused)
      ? focused.dataset.websiteFocusKey || ""
      : "");
    const refreshError = currentMain.dataset.refreshFailed || words().loadFailed;
    const result = await fetchDocument(url, { cache: "no-store" });
    if (taskPanelState !== state || !result.response.ok) throw new Error(refreshError);
    const nextMain = result.document?.querySelector(`main[data-task-page]${expectedKind ? `[data-task-kind="${expectedKind}"]` : ""}`);
    if (!nextMain) throw new Error(refreshError);

    state.cleanups.splice(0).forEach(cleanup => cleanup());
    const imported = document.importNode(nextMain, true);
    removeWebsiteTaskPanelBackLink(imported);
    const heading = imported.querySelector("h1");
    if (heading) {
      heading.id ||= `task-panel-heading-${Date.now()}`;
      panel.setAttribute("aria-labelledby", heading.id);
    }
    currentMain.replaceWith(imported);
    initTaskPanelMain(imported, state.cleanups);
    const nextScroller = imported.querySelector("[data-website-detail-scroll]") || panel;
    nextScroller.scrollTop = scrollTop;
    if (focusKey) {
      const focusTarget = imported.querySelector(`[data-website-focus-key="${CSS.escape(focusKey)}"]`);
      focusTarget?.focus({ preventScroll: true });
    }
    return imported;
  }

  function openTask(url, push = true, trigger = null) {
    const destination = new URL(url, location.href).href;
    if (navigationBusy) return Promise.resolve();
    if (taskPanelRequest?.url === destination) return taskPanelRequest.promise;
    cancelTaskPanelRequest();

    const request = {
      url: destination,
      controller: new AbortController(),
      trigger,
      promise: null
    };
    taskPanelRequest = request;
    setTaskLinkBusy(trigger, true);

    request.promise = (async () => {
      try {
        const result = await fetchDocument(destination, { signal: request.controller.signal });
        if (taskPanelRequest !== request) return;
        const main = result.document?.querySelector("main[data-task-page]");
        if (!main || !result.response.ok) {
          if (showServerError(result, {
            url: destination,
            method: "GET",
            returnFocus: trigger,
            includeClientErrors: true,
            force: result.response.ok,
            retryLabel: words().serverErrorRetryTask,
            retry: () => openTask(destination, push, trigger),
          })) return;
          return;
        }
        if (taskPanelRequest !== request) return;
        buildTaskPanel(main, result.response.url, push);
      } catch (error) {
        if (error?.name !== "AbortError" && taskPanelRequest === request) {
          showServerError({ response: { status: 0, url: destination }, text: words().loadFailed }, {
            url: destination,
            method: "GET",
            returnFocus: trigger,
            force: true,
            retryLabel: words().serverErrorRetryTask,
            retry: () => openTask(destination, push, trigger),
          });
        }
      } finally {
        setTaskLinkBusy(trigger, false);
        if (taskPanelRequest === request) taskPanelRequest = null;
      }
    })();
    return request.promise;
  }

  async function refreshExternalGroup(groupID, options = {}) {
    if (!groupID) return false;
    const selector = `[data-external-group-id="${CSS.escape(groupID)}"]`;
    const currentGroup = document.querySelector(selector);
    if (!currentGroup) return false;
    const returnFocus = options.returnFocus || document.activeElement;
    try {
      const result = await fetchDocument("/config/external-interfaces", { cache: "no-store" });
      const nextGroup = result.document?.querySelector(selector);
      if (!result.response.ok || !nextGroup) {
        showServerError(result, {
          url: "/config/external-interfaces", method: "GET", returnFocus,
          includeClientErrors: true, force: true,
          retry: () => refreshExternalGroup(groupID, options),
        });
        return false;
      }
      const imported = document.importNode(nextGroup, true);
      imported.open = currentGroup.open || options.reopenManager === true;
      currentGroup.replaceWith(imported);
      renderIcons(imported);
      localizeTimes(imported);
      if (options.reopenManager) {
        const manager = imported.querySelector("details[data-external-key-manager]");
        if (manager) {
          manager.open = true;
          manager.querySelector(":scope > summary")?.setAttribute("aria-expanded", "true");
          document.body.style.overflow = "hidden";
          requestAnimationFrame(() => manager.querySelector(".external-key-manager__sheet")?.focus());
        }
      } else {
        (options.returnFocusSelector ? imported.querySelector(options.returnFocusSelector) : imported.querySelector(":scope > summary"))?.focus({ preventScroll: true });
      }
      return true;
    } catch {
      showServerError({ response: { status: 0, url: "/config/external-interfaces" }, text: words().loadFailed }, {
        url: "/config/external-interfaces", method: "GET", returnFocus, force: true,
        retry: () => refreshExternalGroup(groupID, options),
      });
      return false;
    }
  }

  function closeTaskPanel(useHistory = true, restoreFocus = true) {
    if (!taskPanelState) return;
    const { host, cleanups = [], background = [], returnFocus, returnURL } = taskPanelState;
    const refreshAfterClose = useHistory && host.querySelector("main[data-task-refresh-on-close]");
    const taskMain = host.querySelector("main[data-task-page]");
    const groupID = refreshAfterClose ? taskMain?.dataset.externalGroupId || "" : "";
    const reopenManager = Boolean(groupID && taskMain?.dataset.taskKind?.startsWith("external-key-"));
    taskPanelState = null;
    cleanups.splice(0).forEach(cleanup => cleanup());
    background.forEach(({ child, inert, ariaHidden }) => {
      child.inert = inert;
      if (ariaHidden === null) child.removeAttribute("aria-hidden");
      else child.setAttribute("aria-hidden", ariaHidden);
    });
    host.classList.remove("is-open");
    document.body.classList.remove("has-task-panel");
    window.setTimeout(() => host.remove(), 210);
    if (restoreFocus && returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
    if (useHistory && history.state?.task) {
      if (groupID) taskPanelGroupRefreshAfterClose = { groupID, reopenManager };
      else if (refreshAfterClose) taskPanelRefreshAfterCloseURL = returnURL;
      taskPanelHistoryClosePending = true;
      history.back();
    } else if (groupID) {
      refreshExternalGroup(groupID, { reopenManager });
    } else if (refreshAfterClose) {
      navigate(returnURL, false);
    }
  }

  function resetSubmit(form) {
    form.removeAttribute("aria-busy");
    form.querySelectorAll("[data-submit-original]").forEach(button => {
      button.innerHTML = button.dataset.submitOriginal;
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.style.minWidth = button.dataset.submitOriginalMinWidth;
      button.style.width = button.dataset.submitOriginalWidth;
      delete button.dataset.submitOriginal;
      delete button.dataset.submitOriginalMinWidth;
      delete button.dataset.submitOriginalWidth;
    });
    form.querySelectorAll("[data-submitter-mirror]").forEach(input => input.remove());
  }

  function closeFileConflictDialog() {
    const dialog = activeFileConflictDialog;
    if (!dialog) return;
    activeFileConflictDialog = null;
    if (dialog.open) dialog.close();
    dialog.remove();
  }

  function openDocumentFileConflict(main) {
    closeFileConflictDialog();
    const sheet = main.querySelector(".file-conflict-sheet");
    if (!sheet) return false;
    const dialog = document.createElement("dialog");
    dialog.className = "file-conflict-dialog";
    dialog.append(document.importNode(sheet, true));
    activeFileConflictDialog = dialog;
    document.body.append(dialog);
    const skip = dialog.querySelector("[data-conflict-skip]");
    skip?.addEventListener("click", event => {
      event.preventDefault();
      closeFileConflictDialog();
    });
    dialog.addEventListener("close", () => {
      if (activeFileConflictDialog === dialog) {
        activeFileConflictDialog = null;
        dialog.remove();
      }
    }, { once: true });
    renderIcons(dialog);
    dialog.showModal();
    skip?.focus();
    return true;
  }

  function confirmDocumentAction(main, form, submitter) {
    const confirmationForm = main?.querySelector("form");
    const confirmationSubmitter = confirmationForm?.querySelector('button[type="submit"],input[type="submit"]');
    const heading = main?.querySelector("h1")?.textContent.trim();
    if (!confirmationForm || !confirmationSubmitter || !heading) return false;
    const message = [
      main.querySelector(":scope > p")?.textContent.trim(),
      main.querySelector(":scope > code")?.textContent.trim(),
      ...[...main.querySelectorAll("dl > div")].map(fact => {
        const label = fact.querySelector("dt")?.textContent.trim();
        const value = fact.querySelector("dd")?.textContent.trim();
        return label && value ? `${label}: ${value}` : "";
      }),
    ].filter(Boolean).join("\n");

    // 修复服务端 409 确认页被误判为网络错误；保留原工作区并按服务端字段显式二次提交。
    showActionDialog({
      title: heading,
      message,
      confirmLabel: confirmationLabel(confirmationSubmitter),
      dangerous: confirmationSubmitter.classList.contains("button--danger") || confirmationSubmitter.classList.contains("danger-action"),
      returnFocus: submitter || form,
    }).then(confirmed => {
      if (!confirmed || !form.isConnected) return;
      const existingNames = new Set([...form.elements]
        .filter(field => !field.matches('button,input[type="submit"],input[type="image"]'))
        .map(field => field.name)
        .filter(Boolean));
      [...confirmationForm.elements].forEach(field => {
        if (!field.name || existingNames.has(field.name) || field === confirmationSubmitter) return;
        const mirror = document.createElement("input");
        mirror.type = "hidden";
        mirror.name = field.name;
        mirror.value = field.value;
        mirror.dataset.serverConfirmationMirror = "";
        form.append(mirror);
        existingNames.add(field.name);
      });
      if (confirmationSubmitter.name && !existingNames.has(confirmationSubmitter.name)) {
        const mirror = document.createElement("input");
        mirror.type = "hidden";
        mirror.name = confirmationSubmitter.name;
        mirror.value = confirmationSubmitter.value;
        mirror.dataset.serverConfirmationMirror = "";
        form.append(mirror);
      }
      // Let the first request restore the form before starting the explicit second submission.
      // Server-provided mirrors carry the initiating button's semantic values.
      window.setTimeout(() => {
        if (!form.isConnected) return;
        resetSubmit(form);
        submitAsync(form, null);
      }, 0);
    });
    return true;
  }

  function chooseUploadConflict(conflicts) {
    closeFileConflictDialog();
    return new Promise(resolve => {
      const dialog = document.createElement("dialog");
      dialog.className = "file-conflict-dialog";
      const sheet = document.createElement("section");
      sheet.className = "file-conflict-sheet";
      const header = document.createElement("header");
      const icon = document.createElement("span");
      icon.className = "file-conflict-icon";
      icon.dataset.lucide = "files";
      icon.setAttribute("aria-hidden", "true");
      const copy = document.createElement("div");
      const heading = document.createElement("h2");
      heading.id = `file-conflict-title-${Date.now()}`;
      heading.textContent = words().conflictTitle;
      const description = document.createElement("p");
      description.textContent = `${words().conflictDescription} ${words().conflictBatchDescription}`;
      copy.append(heading, description);
      const close = document.createElement("button");
      close.className = "icon-button";
      close.type = "button";
      close.setAttribute("aria-label", words().conflictClose);
      close.append(makeIcon("x"));
      header.append(icon, copy, close);

      const list = document.createElement("ul");
      list.className = "file-conflict-list";
      conflicts.slice(0, 6).forEach(conflict => {
        const item = document.createElement("li");
        const current = document.createElement("code");
        current.textContent = conflict.name;
        const arrow = makeIcon("arrow-right");
        const suggested = document.createElement("code");
        suggested.textContent = conflict.suggested;
        item.append(current, arrow, suggested);
        list.append(item);
      });
      if (conflicts.length > 6) {
        const more = document.createElement("li");
        more.className = "file-conflict-list__more";
        more.textContent = `+${conflicts.length - 6} ${words().conflictMore}`;
        list.append(more);
      }

      const note = document.createElement("p");
      note.className = "file-conflict-note";
      const noteCopy = document.createElement("span");
      noteCopy.textContent = words().conflictOverwriteNote;
      note.append(makeIcon("archive-restore"), noteCopy);
      const canOverwrite = conflicts.every(conflict => conflict.canOverwrite);
      if (!canOverwrite) {
        const unavailable = document.createElement("span");
        unavailable.className = "file-conflict-note__detail";
        unavailable.textContent = words().conflictOverwriteUnavailable;
        noteCopy.append(unavailable);
      }

      const quickRunNames = [...new Set(conflicts.flatMap(conflict => Array.isArray(conflict.quickRunNames) ? conflict.quickRunNames : []))];
      const quickRunCount = conflicts.reduce((total, conflict) => total + (Number(conflict.quickRunCount) || 0), 0);
      let synchronizeQuickRuns = null;
      let quickRunNotice = null;
      if (quickRunNames.length) {
        quickRunNotice = document.createElement("label");
        quickRunNotice.className = "file-conflict-quick-runs";
        const quickRunCopy = document.createElement("span");
        quickRunCopy.className = "file-conflict-quick-runs__copy";
        const quickRunTitle = document.createElement("strong");
        quickRunTitle.textContent = words().conflictQuickRunTitle;
        const quickRunDescription = document.createElement("small");
        quickRunDescription.textContent = words().conflictQuickRunDescription;
        const quickRunList = document.createElement("small");
        quickRunList.className = "file-conflict-quick-runs__names";
        quickRunList.textContent = quickRunNames.join(" · ");
        quickRunCopy.append(quickRunTitle, quickRunDescription, quickRunList);
        synchronizeQuickRuns = document.createElement("input");
        synchronizeQuickRuns.className = "switch";
        synchronizeQuickRuns.type = "checkbox";
        synchronizeQuickRuns.setAttribute("aria-label", words().conflictQuickRunChoice.replace("%d", String(quickRunCount)));
        quickRunNotice.append(quickRunCopy, synchronizeQuickRuns);
      }

      const footer = document.createElement("footer");
      const skip = document.createElement("button");
      skip.className = "button button--quiet";
      skip.type = "button";
      skip.textContent = words().conflictSkip;
      const overwrite = document.createElement("button");
      overwrite.className = "button button--danger";
      overwrite.type = "button";
      overwrite.disabled = !canOverwrite;
      overwrite.append(makeIcon("archive-restore"), document.createTextNode(words().conflictOverwrite));
      const rename = document.createElement("button");
      rename.className = "button button--primary";
      rename.type = "button";
      rename.append(makeIcon("file-pen-line"), document.createTextNode(words().conflictRename));
      footer.append(skip, overwrite, rename);
      sheet.append(header, list, note);
      if (quickRunNotice) sheet.append(quickRunNotice);
      sheet.append(footer);
      dialog.append(sheet);
      dialog.setAttribute("aria-labelledby", heading.id);
      document.body.append(dialog);
      activeFileConflictDialog = dialog;

      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        activeFileConflictDialog = null;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(value);
      };
      close.addEventListener("click", () => finish(""));
      skip.addEventListener("click", () => finish("skip"));
      overwrite.addEventListener("click", () => finish({ action: "overwrite", syncQuickRuns: Boolean(synchronizeQuickRuns?.checked) }));
      rename.addEventListener("click", () => finish("rename"));
      dialog.addEventListener("cancel", event => {
        event.preventDefault();
        finish("");
      });
      renderIcons(dialog);
      dialog.showModal();
      skip.focus();
    });
  }

  function closeUploadResultsDialog(refresh = true) {
    const state = activeUploadResultsDialog;
    if (!state) return;
    activeUploadResultsDialog = null;
    if (state.dialog.open) state.dialog.close();
    state.dialog.remove();
    if (refresh) navigate(state.refreshURL, false, { preserveScroll: true });
  }

  function showUploadResults(main) {
    const source = main?.querySelector(".upload-results-sheet");
    const refreshURL = main?.dataset.refreshUrl;
    if (!source || !refreshURL) return false;
    closeUploadResultsDialog(false);
    const dialog = document.createElement("dialog");
    dialog.className = "upload-results-dialog";
    dialog.setAttribute("aria-labelledby", "upload-results-title");
    dialog.append(document.importNode(source, true));
    document.body.append(dialog);
    activeUploadResultsDialog = { dialog, refreshURL };
    const close = () => closeUploadResultsDialog(true);
    dialog.querySelectorAll("[data-upload-results-close]").forEach(control => {
      control.addEventListener("click", event => {
        event.preventDefault();
        close();
      });
    });
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      close();
    });
    dialog.addEventListener("close", () => {
      if (activeUploadResultsDialog?.dialog === dialog) close();
    }, { once: true });
    renderIcons(dialog);
    dialog.showModal();
    dialog.querySelector("[data-upload-results-close]")?.focus();
    return true;
  }

  async function submitFileUpload(form) {
    const data = new FormData(form);
    const dropped = droppedFolderUploads.get(form);
    if (dropped?.length) {
      data.delete("files");
      data.delete("relative_path");
      dropped.forEach(({ file, relativePath }) => {
        data.append("files", file, file.name);
        data.append("relative_path", relativePath);
      });
    }
    const files = dropped?.map(item => item.file) || data.getAll("files").filter(value => value instanceof File && value.name);
    const uploadNames = dropped?.map(item => item.relativePath) || files.map(file => file.name);
    const preservesFolder = uploadNames.some((name, index) => name !== files[index]?.name);
    const uploadURL = files.length === 1 && !preservesFolder ? "/resources/files/upload" : form.action;
    const progressNode = form.querySelector("[data-file-upload-progress]");
    const renderProgress = event => {
      if (!progressNode) return;
      const detail = event.detail || {};
      progressNode.hidden = false;
      progressNode.textContent = detail.phase === "committing"
        ? (locale() === "zh-CN" ? "传输完成，正在校验并提交整个批次…" : "Transfer complete. Validating and committing the batch…")
        : `${detail.percent || 0}% · ${detail.name || ""} (${detail.index || 0}/${detail.count || files.length})`;
    };
    form.addEventListener("file-upload-progress", renderProgress);
    const preflight = new URLSearchParams();
    preflight.set("csrf_token", String(data.get("csrf_token") || ""));
    preflight.set("path", String(data.get("path") || ""));
    uploadNames.forEach(name => preflight.append("name", name));
    let action = "skip";
    try {
      const response = await fetch("/resources/files/conflicts", {
        method: "POST",
        body: preflight,
        credentials: "same-origin",
        headers: { "Accept": "application/json" },
      });
      if (response.ok) {
        const payload = await response.json();
        const conflicts = Array.isArray(payload.conflicts) ? payload.conflicts : [];
        if (conflicts.length) {
          const choice = await chooseUploadConflict(conflicts);
          if (!choice) {
            resetSubmit(form);
            form.removeEventListener("file-upload-progress", renderProgress);
            form.dispatchEvent(new CustomEvent("file-upload-cancelled"));
            return;
          }
          if (typeof choice === "string") {
            if (choice === "skip" && files.length > 1) {
              resetSubmit(form);
              form.removeEventListener("file-upload-progress", renderProgress);
              form.dispatchEvent(new CustomEvent("file-upload-cancelled"));
              return;
            }
            action = choice;
          }
          else {
            action = choice.action;
            data.set("sync_quick_runs", choice.syncQuickRuns ? "1" : "");
          }
        }
      }
    } catch { /* the upload remains safe because the server defaults to skip */ }
    const actionInput = form.querySelector('input[name="conflict_action"]');
    if (actionInput) actionInput.value = action;
    data.set("conflict_action", action);
    try {
      const result = await uploadDocument(uploadURL, data, form, files);
      const resultsMain = result.document?.querySelector("main[data-upload-results]");
      if (resultsMain && result.response.ok) {
        const submittedFromTask = taskPanelState?.host.contains(form);
        if (submittedFromTask) closeTaskPanel(false, false);
        droppedFolderUploads.delete(form);
        form.querySelectorAll('input[type="file"]').forEach(file => { file.value = ""; });
        resetSubmit(form);
        if (showUploadResults(resultsMain)) return;
      }
      if (showServerError(result, {
        url: uploadURL,
        method: "POST",
        includeClientErrors: true,
        returnFocus: form.querySelector('button[type="submit"]') || form,
        retryLabel: words().serverErrorRetryAction,
        retryIcon: "rotate-ccw",
        retry: () => submitFileUpload(form),
      })) return;
      throw new Error(`Upload failed (${result.response.status})`);
    } catch {
      form.dispatchEvent(new CustomEvent("file-upload-failed", { detail: { message: words().submitFailed } }));
      if (!form.hasAttribute("data-file-drop-form")) {
        form.querySelector("[data-async-submit-error]")?.remove();
        const message = document.createElement("p");
        message.className = "async-submit-error";
        message.dataset.asyncSubmitError = "";
        message.setAttribute("role", "alert");
        message.tabIndex = -1;
        message.textContent = words().submitFailed;
        form.prepend(message);
        message.focus();
      }
    } finally {
      form.removeEventListener("file-upload-progress", renderProgress);
      resetSubmit(form);
    }
  }

  async function submitAsync(form, submitter, options = {}) {
    form.querySelector("[data-async-submit-error]")?.remove();
    const submittingTaskState = taskPanelState?.host.contains(form) ? taskPanelState : null;
    const externalGroupID = form.closest("[data-external-group-id]")?.dataset.externalGroupId || "";
    const reopenExternalKeyManager = Boolean(
      form.closest("[data-external-key-manager]") ||
      form.closest('main[data-task-kind^="external-key-"]'),
    );
    const data = new FormData(form);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    if (form.method.toLowerCase() === "get") {
      const destination = new URL(formActionURL(form, submitter));
      destination.search = "";
      data.forEach((value, name) => {
        if (typeof value === "string" && value !== "") destination.searchParams.append(name, value);
      });
      const scheduleSearch = form.querySelector("[data-schedule-filter-name]");
      if (scheduleSearch && scheduleSearch.value.trim() !== scheduleSearch.dataset.scheduleFilterName) {
        destination.searchParams.delete("schedule_id");
      }
      const quickRunSearch = form.querySelector("[data-quick-run-filter-name]");
      if (quickRunSearch && quickRunSearch.value.trim() !== quickRunSearch.dataset.quickRunFilterName) {
        destination.searchParams.delete("quick_run_id");
      }
      if (form.matches("[data-file-search]") && !destination.searchParams.get("sort")) {
        destination.searchParams.delete("direction");
      }
      try {
        await navigate(destination.href, options.pushHistory ?? form.hasAttribute("data-async-push"), {
          focusSelector: form.dataset.focusAfterNavigation,
          preserveScroll: Boolean(options.regionSelector),
          regionSelector: options.regionSelector,
        });
      } finally {
        resetSubmit(form);
      }
      return;
    }
    try {
      const action = formActionURL(form, submitter);
      const result = await fetchDocument(action, { method: form.method, body: data, headers: form.querySelector("[name=flow_yaml]") ? {Accept: "application/json"} : {}, stepUpReturnFocus: submitter || form });
      if (submittingTaskState && taskPanelState !== submittingTaskState) return;
      if (!submittingTaskState && !form.isConnected) return;
      const fileConflict = result.document?.querySelector("main[data-file-conflict]");
      if (fileConflict && openDocumentFileConflict(fileConflict)) return;
      const confirmation = result.response.status === 409
        ? result.document?.querySelector("main.confirmation-page")
        : null;
      if (confirmation && confirmDocumentAction(confirmation, form, submitter)) return;
      // Keep YAML validation beside its input, preserving the draft and editor context.
      if (result.response.status === 422 && form.querySelector('[name="flow_yaml"]') && result.text) {
        let validation; try { validation = JSON.parse(result.text); } catch (_) {}
        if (validation?.field === "flow_yaml") {
          const input = form.querySelector('[name="flow_yaml"]');
          let message = form.querySelector('[data-flow-validation]');
          if (!message) { message = document.createElement("p"); message.dataset.flowValidation = ""; message.className = "page-error"; message.setAttribute("role", "alert"); message.id = "flow-validation-" + form.action.split("/").pop(); input.before(message); }
          message.textContent = dashboardLocaleText("流程配置有误：", "Invalid flow configuration: ") + validation.message;
          input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", message.id); input.focus({preventScroll:true});
          const line = Number(validation.line);
          if (line > 0) { const rows = input.value.split("\n"); const start = rows.slice(0, line - 1).reduce((n,row)=>n+row.length+1,0); input.setSelectionRange(start, start+(rows[line-1]||"").length); }
          message.scrollIntoView({block:"center"});
          input.addEventListener("input", () => {message.remove(); input.removeAttribute("aria-invalid"); input.removeAttribute("aria-describedby");}, {once:true});
          return;
        }
      }
      const responseMain = result.document?.querySelector("main");
      const refreshSelector = form.dataset.asyncRefresh;
      const isTaskValidation = result.response.status === 422 && responseMain &&
        !responseMain.matches(".error-page");
      // 修复快速创建的 409 来源冲突被当作通用错误：可继续操作的任务页应留在抽屉内展示。
      const isTaskContinuation = result.response.status === 409 &&
        responseMain?.matches("[data-task-page]:not(.error-page)");
      if (!result.response.ok && !isTaskValidation) {
        if (isTaskContinuation) {
          // Continue below so the task panel can render the recoverable conflict.
        } else {
        const retryable = form.hasAttribute("data-server-error-retry");
        showServerError(result, {
          url: action,
          method: form.method,
          returnFocus: submitter || form,
          includeClientErrors: true,
          force: true,
          fallbackMessage: words().submitFailed,
          retryLabel: retryable ? words().serverErrorRetryAction : words().serverErrorRefresh,
          retryIcon: retryable ? "rotate-ccw" : "refresh-cw",
          retry: retryable
            ? () => submitAsync(form, submitter, options)
            : () => navigate(location.href, false),
        });
        return;
        }
      }
      if (result.response.redirected && result.response.ok) {
        const destination = result.response.url;
        const redirectedTask = result.document?.querySelector("main[data-task-page]");
        if (!submittingTaskState && redirectedTask && matchMedia("(min-width: 761px)").matches) {
          buildTaskPanel(redirectedTask, destination, true);
          return;
        }
        const currentRegion = refreshSelector ? document.querySelector(refreshSelector) : null;
        const nextRegion = refreshSelector ? result.document?.querySelector(refreshSelector) : null;
        if (currentRegion && nextRegion) {
          const drawerToClose = form.hasAttribute("data-async-close-drawer")
            ? form.closest("details.mysql-drawer")
            : null;
          // Database mutations update their workspace region without replacing the page shell or losing scroll state.
          currentRegion.replaceWith(document.importNode(nextRegion, true));
          // Custom-tab mutations also refresh the dynamic External navigation group immediately.
          if (currentRegion.matches("[data-custom-tabs-page]")) await refreshShellNavigation(result.document);
          if (drawerToClose) {
            drawerToClose.open = false;
            document.body.style.overflow = "";
          }
          document.title = result.document.title;
          history.replaceState({ pjax: true }, "", destination);
          updateShellLocation(destination);
          initPage();
		  document.body.classList.toggle("has-custom-dashboard-drawer", Boolean(document.querySelector("[data-dashboard-drawer][open]")));
          return;
        }
        if (options.fullNavigationOnSuccess) {
          location.assign(destination);
          return;
        }
        if (submittingTaskState) {
          // Refresh the instance name after saving in place so the shell reflects the saved value.
          if (form.closest('[data-instance-name-settings]')) {
            let nextBrand = result.document?.querySelector('.brand-name');
            if (!nextBrand) {
              try {
                const shellResponse = await fetch(submittingTaskState.returnURL, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
                if (shellResponse.ok) nextBrand = new DOMParser().parseFromString(await shellResponse.text(), 'text/html').querySelector('.brand-name');
              } catch { /* The saved name is still available on the next full navigation. */ }
            }
            const brand = document.querySelector('.brand-name');
            if (brand && nextBrand) { brand.textContent = nextBrand.textContent; brand.className = nextBrand.className; }
          }
          const returnURL = submittingTaskState.returnURL;
          const nextTask = result.document?.querySelector("main[data-task-page]");
          if (nextTask) {
            buildTaskPanel(nextTask, destination, false);
            taskPanelState.returnURL = returnURL;
            history.replaceState(
              { task: true, returnURL, taskURL: destination },
              "",
              returnURL,
            );
            return;
          }
          if (externalGroupID && new URL(destination, location.href).pathname === "/config/external-interfaces") {
            taskPanelGroupRefreshAfterClose = { groupID: externalGroupID, reopenManager: reopenExternalKeyManager };
            closeTaskPanel(true);
            return;
          }
          closeTaskPanel(false);
          if (destination === returnURL && history.state?.task) {
            history.replaceState({ pjax: true }, "", destination);
            history.back();
            return;
          }
          history.replaceState({ pjax: true }, "", destination);
          await navigate(destination, false);
        } else if (externalGroupID && new URL(destination, location.href).pathname === "/config/external-interfaces") {
          await refreshExternalGroup(externalGroupID, { reopenManager: reopenExternalKeyManager });
        } else {
          await navigate(destination, true);
        }
        return;
      }
      const nextMain = responseMain;
      if (nextMain) {
        const currentRegion = refreshSelector ? document.querySelector(refreshSelector) : null;
        const nextRegion = refreshSelector ? result.document?.querySelector(refreshSelector) : null;
        if (currentRegion && nextRegion) {
          // SQL execution and other non-redirecting database actions refresh only their owned detail region.
          cleanupPage();
          currentRegion.replaceWith(document.importNode(nextRegion, true));
          if (currentRegion.matches("[data-custom-tabs-page]")) await refreshShellNavigation(result.document);
          document.title = result.document.title;
          document.documentElement.lang = result.document.documentElement.lang || document.documentElement.lang;
          initPage();
          return;
        }
        if (options.fullNavigationOnSuccess && submittingTaskState && !nextMain.matches("[data-task-page]")) {
          closeTaskPanel(false);
          document.querySelector("main")?.replaceWith(document.importNode(nextMain, true));
          document.title = result.document.title;
          history.replaceState({ pjax: true }, "", result.response.url || submittingTaskState.returnURL);
          initPage();
          return;
        }
        if (submittingTaskState && nextMain.matches("[data-task-page]")) {
          const returnURL = submittingTaskState.returnURL;
          buildTaskPanel(nextMain, result.response.url, false);
          taskPanelState.returnURL = returnURL;
          history.replaceState(
            { task: true, returnURL, taskURL: result.response.url },
            "",
            returnURL,
          );
          return;
        }
        const target = submittingTaskState ? submittingTaskState.host.querySelector("main") : document.querySelector("main");
        document.documentElement.setAttribute("data-pjax-swapped", "");
        target?.replaceWith(document.importNode(nextMain, true));
        if (!submittingTaskState) document.title = result.document.title;
        initPage();
        return;
      }
      if (!result.response.ok) throw new Error(`HTTP ${result.response.status}`);
    } catch (error) {
	  if (window.ScriptBoardStepUpCancelled?.(error)) return;
      const message = document.createElement("p");
      message.className = "async-submit-error";
      message.dataset.asyncSubmitError = "";
      message.setAttribute("role", "alert");
      message.tabIndex = -1;
      message.textContent = words().submitFailed;
      form.prepend(message);
      message.focus();
    } finally {
      resetSubmit(form);
    }
  }

  function showUpdateReconnect(main, title, description) {
    if (!main) return;
    main.querySelector(".update-reconnect")?.remove();
    const notice = document.createElement("aside");
    notice.className = "update-reconnect";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    notice.innerHTML = '<span data-lucide="loader-circle" aria-hidden="true"></span><div><strong></strong><p></p></div>';
    notice.querySelector("strong").textContent = title;
    notice.querySelector("p").textContent = description;
    main.prepend(notice);
    renderIcons(notice);
  }

  async function submitUpdateApply(form, submitter) {
    const data = new FormData(form);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    try {
	  const response = await fetchWithStepUp(form.action, {
        method: "POST",
        body: data,
        credentials: "same-origin",
        headers: { "Accept": "application/json" },
	  }, submitter || form);
      if (!response.ok) {
        throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
      }
      const payload = await response.json();
      const main = document.querySelector("[data-updates-page]");
      showUpdateReconnect(main, main?.dataset.updateInstallingTitle, main?.dataset.updateInstallingDescription);
      let delay = 1000;
      let sawOffline = false;
      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, delay));
        try {
          const status = await fetch(payload.status_url || "/settings/updates/status", {
            credentials: "same-origin",
            cache: "no-store",
          });
          if (status.ok) {
            const snapshot = await status.json();
            const phase = snapshot.operation?.phase;
            if (sawOffline || ["committed", "rolled_back", "failed_safe", "needs_recovery"].includes(phase)) {
              location.assign("/settings/updates");
              return;
            }
          } else {
            sawOffline = true;
          }
        } catch {
          sawOffline = true;
        }
        delay = Math.min(5000, delay + 1000);
      }
      location.assign("/settings/updates");
    } catch (error) {
	  if (window.ScriptBoardStepUpCancelled?.(error)) { resetSubmit(form); return; }
      const main = document.querySelector("[data-updates-page]");
      const title = main?.dataset.updateStartError || "Unable to start the update.";
      showActionDialog({
        title,
        message: error?.message || words().submitFailed,
        confirmLabel: words().serverErrorClose,
        closeOnly: true,
        dangerous: true,
      });
      resetSubmit(form);
    }
  }

  async function submitServiceRestart(form, submitter) {
    const data = new FormData(form);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    const main = document.querySelector("[data-updates-page]");
    try {
	  const response = await fetchWithStepUp(form.action, {
        method: "POST",
        body: data,
        credentials: "same-origin",
        headers: { "Accept": "application/json" },
	  }, submitter || form);
      if (!response.ok) {
        throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
      }
      const payload = await response.json();
      showUpdateReconnect(main, main?.dataset.restartTitle, main?.dataset.restartDescription);
      let delay = 750;
      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, delay));
        try {
          const status = await fetch(payload.status_url || "/settings/updates/status", {
            credentials: "same-origin",
            cache: "no-store",
          });
          if (status.ok) {
            const snapshot = await status.json();
            if (snapshot.instance_id && snapshot.instance_id !== payload.instance_id) {
              location.assign("/settings/updates");
              return;
            }
          }
        } catch {
          // The expected disconnect is resolved by the next poll.
        }
        delay = Math.min(5000, delay + 750);
      }
      location.assign("/settings/updates");
    } catch (error) {
	  if (window.ScriptBoardStepUpCancelled?.(error)) { resetSubmit(form); return; }
      const title = main?.dataset.restartError || "Unable to restart the service.";
      showActionDialog({
        title,
        message: error?.message || words().submitFailed,
        confirmLabel: words().serverErrorClose,
        closeOnly: true,
        dangerous: true,
      });
      resetSubmit(form);
    }
  }

  async function submitLogin(form, submitter) {
    const errorBox = document.querySelector("[data-login-error]");
    const errorMessage = document.querySelector("[data-login-error-message]");
    const data = new FormData(form);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    try {
      const response = await fetch(form.action, {
        method: "POST", body: data, credentials: "same-origin",
        headers: { "Accept": "application/json" }
      });
      const payload = await response.json();
      if (response.ok && payload.redirect) {
        location.assign(payload.redirect);
        return;
      }
      if (payload.csrf_token) form.elements.csrf_token.value = payload.csrf_token;
      if (errorBox && errorMessage) {
        errorMessage.textContent = payload.error || form.dataset.networkError;
        errorBox.hidden = false;
      }
    } catch {
      if (errorBox && errorMessage) {
        errorMessage.textContent = form.dataset.networkError;
        errorBox.hidden = false;
      }
    } finally {
      resetSubmit(form);
    }
  }

  function chartValues(points, key, maximum = false) {
    return points.map(point => {
      const source = maximum ? point.maximum : point.average;
      const values = source?.values;
      if (!values || !Object.prototype.hasOwnProperty.call(values, key)) return undefined;
      const value = Number(values[key]);
      return Number.isFinite(value) ? value : undefined;
    });
  }

  function chartCeiling(points, series) {
    if (series.some(({ key }) => key.endsWith("Percent"))) return 100;
    const values = series.flatMap(({ key, maximum = false }) => chartValues(points, key, maximum).filter(value => value !== undefined));
    return Math.max(1, ...values);
  }

  function drawPath(points, key, maximum = false, ceiling = undefined) {
    const values = chartValues(points, key, maximum);
    if (!values.length) return "";
    const isPercent = key.endsWith("Percent");
    const scale = ceiling ?? (isPercent ? 100 : Math.max(1, ...values.filter(value => value !== undefined)));
    let drawing = false;
    return values.map((value, index) => {
      if (value === undefined) {
        drawing = false;
        return "";
      }
      const x = values.length === 1 ? 0 : index * 1000 / (values.length - 1);
      const y = 78 - Math.min(1, Math.max(0, value / scale)) * 74;
      const command = drawing ? "L" : "M";
      drawing = true;
      return `${command}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).filter(Boolean).join(" ");
  }

  async function initOverview(cleanups) {
    const root = document.querySelector("[data-host-overview]");
    if (!root) return;
    const metricCharts = Array.from(root.querySelectorAll("[data-metric-chart]"));
    const duplexCharts = Array.from(root.querySelectorAll("[data-duplex-chart]"));
    if (!metricCharts.length && !duplexCharts.length) return;
    const controller = new AbortController();
    cleanups.push(() => controller.abort());
    try {
      const response = await fetch(`${root.dataset.overviewUrl}?range=${encodeURIComponent(root.dataset.range)}`, {
        credentials: "same-origin", cache: "no-store", signal: controller.signal
      });
      if (!response.ok) return;
      const data = await response.json();
      metricCharts.forEach(chart => {
        const key = chart.dataset.metricChart;
        chart.querySelector("[data-chart-average]")?.setAttribute("d", drawPath(data.series || [], key, false));
        chart.querySelector("[data-chart-peak]")?.setAttribute("d", drawPath(data.series || [], key, true));
      });
      duplexCharts.forEach(chart => {
        const paths = Array.from(chart.querySelectorAll("[data-chart-series]"));
        const series = paths.map(path => ({ key: path.dataset.chartSeries }));
        const ceiling = chartCeiling(data.series || [], series);
        paths.forEach(path => path.setAttribute("d", drawPath(data.series || [], path.dataset.chartSeries, false, ceiling)));
      });
    } catch (error) {
      if (error.name !== "AbortError") console.debug("Overview update unavailable");
    }
  }

  const applicationDetailCopy = {
    "zh-CN": {
      loading: "正在读取运行详情",
      loadingHint: "正在获取历史指标、命令、启动信息和关联进程。",
      loadFailed: "暂时无法读取运行详情",
      retry: "重试",
      history: "历史趋势",
      runtime: "运行详情",
      noHistory: "所选时间范围内还没有足够的指标数据。",
      unavailable: "当前运行详情不可用",
      runtimeReasons: {
        not_running: "应用当前未运行",
        detail_probe_unavailable: "运行详情采集器不可用",
        detail_unavailable: "运行详情未返回可读结果",
        unsupported_application_kind: "暂不支持此类应用的运行详情",
        process_exited: "进程已在采集期间退出",
        identity_restricted: "进程身份受系统权限限制",
        permission_denied: "当前服务账户无权读取这些事实",
      },
      requestErrors: {
        application_not_found: "应用已不在当前快照中",
        snapshot_unavailable: "暂时无法刷新应用快照",
        invalid_history_range: "时间范围无效",
        details_unavailable: "暂时无法读取应用详情",
      },
      average: "平均",
      maximum: "峰值",
      cpu: "CPU",
      memory: "内存",
      disk: "磁盘吞吐",
      read: "读取",
      write: "写入",
      commandLine: "实际命令",
      pid: "PID",
      parentPid: "父 PID",
      user: "用户",
      startedAt: "启动时间",
      durationSeconds: "运行时长",
      architecture: "架构",
      threads: "线程",
      handles: "句柄",
      executablePath: "可执行文件",
      workingDirectory: "工作目录",
      listeningPorts: "监听端口",
      connections: "连接",
      startMethod: "启动方式",
      relatedProcesses: "关联进程",
      copy: "复制命令",
      copied: "已复制",
      seconds: "秒",
      minutes: "分钟",
      hours: "小时",
      empty: "—"
    },
    "en-US": {
      loading: "Reading runtime details",
      loadingHint: "Collecting history, command, startup facts, and related processes.",
      loadFailed: "Runtime details are temporarily unavailable",
      retry: "Retry",
      history: "History",
      runtime: "Runtime details",
      noHistory: "There is not enough metric data in this time range yet.",
      unavailable: "Runtime details are unavailable",
      runtimeReasons: {
        not_running: "The application is not running",
        detail_probe_unavailable: "The runtime detail collector is unavailable",
        detail_unavailable: "The runtime detail collector returned no readable result",
        unsupported_application_kind: "Runtime details are not supported for this application kind",
        process_exited: "The process exited while details were collected",
        identity_restricted: "The process identity is restricted by the operating system",
        permission_denied: "The service account cannot read these runtime facts",
      },
      requestErrors: {
        application_not_found: "The application is no longer in the current snapshot",
        snapshot_unavailable: "The application snapshot cannot be refreshed right now",
        invalid_history_range: "The selected time range is invalid",
        details_unavailable: "Application details cannot be read right now",
      },
      average: "Average",
      maximum: "Peak",
      cpu: "CPU",
      memory: "Memory",
      disk: "Disk throughput",
      read: "Read",
      write: "Write",
      commandLine: "Command",
      pid: "PID",
      parentPid: "Parent PID",
      user: "User",
      startedAt: "Started",
      durationSeconds: "Uptime",
      architecture: "Architecture",
      threads: "Threads",
      handles: "Handles",
      executablePath: "Executable",
      workingDirectory: "Working directory",
      listeningPorts: "Listening ports",
      connections: "Connections",
      startMethod: "Start method",
      relatedProcesses: "Related processes",
      copy: "Copy command",
      copied: "Copied",
      seconds: "seconds",
      minutes: "minutes",
      hours: "hours",
      empty: "—"
    }
  };

  const applicationWords = () => applicationDetailCopy[locale()];
  const applicationValue = (object, camel, pascal = camel[0].toUpperCase() + camel.slice(1)) =>
    object?.[camel] ?? object?.[pascal];
  const escapeMarkup = value => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
  const safeInternalURL = (value, fallback) => {
    try {
      const parsed = new URL(String(value || fallback), location.origin);
      return parsed.origin === location.origin ? `${parsed.pathname}${parsed.search}${parsed.hash}` : fallback;
    } catch (_) {
      return fallback;
    }
  };
  const formatApplicationBytes = value => {
    let bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return applicationWords().empty;
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length - 1) {
      bytes /= 1024;
      unit += 1;
    }
    return `${bytes >= 100 || unit === 0 ? bytes.toFixed(0) : bytes.toFixed(1)} ${units[unit]}`;
  };
  const formatApplicationRate = value => `${formatApplicationBytes(value)}/s`;
  const formatApplicationDuration = value => {
    const seconds = Math.max(0, Number(value) || 0);
    if (seconds >= 3600) return `${(seconds / 3600).toFixed(seconds >= 36000 ? 0 : 1)} ${applicationWords().hours}`;
    if (seconds >= 60) return `${Math.round(seconds / 60)} ${applicationWords().minutes}`;
    return `${Math.round(seconds)} ${applicationWords().seconds}`;
  };
  const formatApplicationTime = value => {
    if (!value) return applicationWords().empty;
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) return String(value);
    return new Intl.DateTimeFormat(locale(), {
      year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
    }).format(date);
  };
  const formatApplicationList = value => {
    if (!Array.isArray(value)) return value || applicationWords().empty;
    return value.length ? value.map(item => {
      if (item == null) return "";
      if (typeof item === "string" || typeof item === "number") return String(item);
      return Object.values(item).filter(part => part !== "" && part != null).join(" · ");
    }).filter(Boolean).join(", ") : applicationWords().empty;
  };

  function applicationSeriesPath(points, key, maximum) {
    if (!points.length || maximum <= 0) return "";
    return points.map((point, index) => {
      const value = Number(applicationValue(point, key)) || 0;
      const x = points.length === 1 ? 0 : (index / (points.length - 1)) * 640;
      const y = 76 - Math.min(1, value / maximum) * 68;
      return `${index ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
    }).join(" ");
  }

  function applicationChart(title, points, series, formatter) {
    const values = points.flatMap(point => series.map(item => Number(applicationValue(point, item.key)) || 0));
    const maximum = Math.max(0, ...values);
    const legend = series.map(item => {
      const average = points.length
        ? points.reduce((total, point) => total + (Number(applicationValue(point, item.key)) || 0), 0) / points.length
        : 0;
      return `<span><i class="application-series application-series--${item.color}"></i>${escapeMarkup(item.label)} ${escapeMarkup(formatter(average))}</span>`;
    }).join("");
    const paths = series.map(item =>
      `<path class="application-series application-series--${item.color}" d="${applicationSeriesPath(points, item.key, maximum)}"></path>`
    ).join("");
    return `<figure class="application-history-chart">
      <figcaption><strong>${escapeMarkup(title)}</strong><span>${legend}</span></figcaption>
      <svg viewBox="0 0 640 84" preserveAspectRatio="none" role="img" aria-label="${escapeMarkup(title)}">
        <line x1="0" y1="76" x2="640" y2="76"></line>
        <line x1="0" y1="42" x2="640" y2="42"></line>
        <line x1="0" y1="8" x2="640" y2="8"></line>
        ${paths}
      </svg>
      <small>${escapeMarkup(applicationWords().maximum)} ${escapeMarkup(formatter(maximum))}</small>
    </figure>`;
  }

  function renderApplicationHistory(payload) {
    const history = applicationValue(payload, "history") || {};
    const points = applicationValue(history, "points") || [];
    if (!points.length) return `<div class="application-detail-empty">${escapeMarkup(applicationWords().noHistory)}</div>`;
    return `<div class="application-history-grid">
      ${applicationChart(applicationWords().cpu, points, [
        { key: "cpuAverage", label: applicationWords().average, color: "accent" },
        { key: "cpuMaximum", label: applicationWords().maximum, color: "faint" }
      ], value => `${Number(value).toFixed(1)}%`)}
      ${applicationChart(applicationWords().memory, points, [
        { key: "memoryAverage", label: applicationWords().average, color: "accent" },
        { key: "memoryMaximum", label: applicationWords().maximum, color: "faint" }
      ], formatApplicationBytes)}
      ${applicationChart(applicationWords().disk, points, [
        { key: "readAverage", label: applicationWords().read, color: "accent" },
        { key: "writeAverage", label: applicationWords().write, color: "warning" }
      ], formatApplicationRate)}
    </div>`;
  }

  function renderApplicationRuntime(payload) {
    const runtime = applicationValue(payload, "runtime") || {};
    const state = applicationValue(runtime, "state") || "unavailable";
    const reasonCode = applicationValue(runtime, "code") || "";
    const showNotice = state !== "available" && state !== "partial";
    const reason = showNotice
      ? applicationWords().runtimeReasons[reasonCode] || applicationWords().unavailable
      : "";
    const facts = applicationValue(runtime, "host") || {};
    const notice = showNotice ? `<div class="application-runtime-notice" data-state="${escapeMarkup(state)}">
      <span data-lucide="${state === "restricted" ? "shield-alert" : "info"}" aria-hidden="true"></span>
      <div><strong>${escapeMarkup(reason)}</strong>
      <p>${escapeMarkup(reasonCode)}</p></div>
    </div>` : "";
    const keys = ["commandLine", "pid", "parentPid", "user", "startedAt", "durationSeconds", "architecture", "threads", "handles", "executablePath", "workingDirectory", "listeningPorts", "connections", "startMethod"];
    const factsHTML = keys.map(key => {
      let value = applicationValue(facts, key);
      if (key === "startedAt") value = formatApplicationTime(value);
      else if (key === "durationSeconds") value = formatApplicationDuration(value);
      else if (Array.isArray(value)) value = formatApplicationList(value);
      else if (value === "" || value == null) value = applicationWords().empty;
      const command = key === "commandLine" && value !== applicationWords().empty
        ? `<button class="application-copy-command" type="button" data-copy-runtime-command data-copy-label="${escapeMarkup(applicationWords().copy)}" data-copied-label="${escapeMarkup(applicationWords().copied)}"><span data-lucide="copy" aria-hidden="true"></span>${escapeMarkup(applicationWords().copy)}</button>`
        : "";
      return `<div class="${key === "commandLine" ? "application-runtime-fact--wide" : ""}">
        <dt>${escapeMarkup(applicationWords()[key] || key)}</dt>
        <dd>${key === "commandLine" ? `<code data-runtime-command>${escapeMarkup(value)}</code>` : escapeMarkup(value)}${command}</dd>
      </div>`;
    }).join("");
    const related = applicationValue(facts, "relatedProcesses") || [];
    const relatedHTML = related.length
      ? `<section class="application-related-processes"><h4>${escapeMarkup(applicationWords().relatedProcesses)}</h4><div class="application-process-list">${
          related.map(process => `<div><strong>${escapeMarkup(applicationValue(process, "name") || applicationValue(process, "command") || applicationWords().empty)}</strong><span>PID ${escapeMarkup(applicationValue(process, "pid") ?? applicationWords().empty)}</span><code>${escapeMarkup(applicationValue(process, "commandLine") || applicationValue(process, "path") || "")}</code></div>`).join("")
        }</div></section>`
      : "";
    return `${notice}<dl class="application-runtime-facts">${factsHTML}</dl>${relatedHTML}`;
  }

  function applicationDetailLoading() {
    return `<div class="application-detail-loading" role="status"><span data-lucide="loader-circle" aria-hidden="true"></span><div><strong>${escapeMarkup(applicationWords().loading)}</strong><p>${escapeMarkup(applicationWords().loadingHint)}</p></div></div>`;
  }

  function initApplications(cleanups) {
    const root = document.querySelector("[data-applications-page]");
    if (!root) return;
    const switches = Array.from(root.querySelectorAll("[data-applications-refresh]"));
    const detailCache = new Map();
    const pendingDetails = new Map();
    const drawerHost = root.querySelector("[data-application-drawer]");
    const drawer = drawerHost?.querySelector(".application-drawer");
    const drawerNavigation = drawerHost?.querySelector("[data-application-drawer-navigation]");
    const detailTabs = Array.from(drawerHost?.querySelectorAll("[data-application-detail-tab]") || []);
    const detailPanels = Array.from(drawerHost?.querySelectorAll("[data-application-detail-panel]") || []);
    const historyOutput = drawerHost?.querySelector("[data-application-history-output]");
    const runtimeOutput = drawerHost?.querySelector("[data-application-runtime-output]");
    const detailTimes = Array.from(drawerHost?.querySelectorAll("[data-application-detail-time]") || []);
    let opener = null;
    let activeRange = "1h";
    let activeMode = "pinned";
    let drawerRequestToken = 0;

    const replaceFromSnapshot = (snapshot, scope) => {
      const facts = snapshot.querySelector(".applications-fact-strip");
      const currentFacts = root.querySelector(".applications-fact-strip");
      if (facts && currentFacts) currentFacts.replaceWith(document.importNode(facts, true));
      const sourceTime = snapshot.querySelector(`[data-applications-refresh-time="${scope}"]`);
      const currentTime = root.querySelector(`[data-applications-refresh-time="${scope}"]`);
      if (sourceTime && currentTime) {
        currentTime.dateTime = sourceTime.dateTime;
        currentTime.textContent = sourceTime.textContent;
      }
      if (scope === "pinned") {
        const source = snapshot.querySelector("[data-pinned-applications]");
        const target = root.querySelector("[data-pinned-applications]");
        if (source && target) {
          target.replaceChildren(...Array.from(source.children, child => document.importNode(child, true)));
        }
      } else {
        const sourceList = snapshot.querySelector("[data-running-applications-list]");
        const targetList = root.querySelector("[data-running-applications-list]");
        if (sourceList && targetList) targetList.replaceChildren(...Array.from(sourceList.children, child => document.importNode(child, true)));
        const sourceSummary = snapshot.querySelector(".application-result-summary");
        const targetSummary = root.querySelector(".application-result-summary");
        if (sourceSummary && targetSummary) targetSummary.replaceChildren(...Array.from(sourceSummary.childNodes, child => document.importNode(child, true)));
      }
      if (drawerHost?.classList.contains("is-open")) {
        opener = Array.from(root.querySelectorAll("[data-application-row]")).find(candidate =>
          candidate.dataset.applicationId === drawerHost.dataset.applicationId &&
          candidate.dataset.applicationMode === drawerHost.dataset.applicationMode
        ) || opener;
        opener?.classList.add("is-selected");
      }
      renderIcons(root);
      localizeTimes(root);
    };

    const refresh = async (scope, state) => {
      if (!state.enabled || state.pending) return;
      state.pending = new AbortController();
      try {
        const result = await fetchDocument(location.href, { cache: "no-store", signal: state.pending.signal });
        if (result.response.ok && result.document && state.enabled) {
          replaceFromSnapshot(result.document, scope);
          state.failed = false;
          state.seconds = 5;
        }
      } catch (error) {
        if (error.name !== "AbortError") {
          state.failed = true;
          console.debug("Application snapshot update unavailable");
        }
      } finally {
        state.pending = null;
        state.render?.();
      }
    };

    switches.forEach(control => {
      const scope = control.dataset.applicationsRefresh;
      const label = control.closest(".applications-refresh")?.querySelector("span");
      const state = {
        enabled: control.getAttribute("aria-checked") === "true",
        pending: null,
        timer: null,
        seconds: 5,
        failed: false,
      };
      const renderState = () => {
        control.setAttribute("aria-checked", String(state.enabled));
        control.setAttribute("aria-label", state.enabled ? control.dataset.pauseLabel : control.dataset.startLabel);
        if (label) {
          const strong = label.querySelector("strong");
          const small = label.querySelector("small");
          if (strong) strong.textContent = state.enabled ? control.dataset.enabledLabel : control.dataset.disabledLabel;
          if (small) {
            if (state.failed) small.textContent = root.dataset.refreshUnavailable || control.dataset.disabledDescription;
            else if (state.enabled) small.textContent = `${control.dataset.enabledDescription} · ${state.seconds}s`;
            else small.textContent = control.dataset.disabledDescription;
          }
        }
        if (scope === "pinned") {
          const fact = root.querySelector("[data-pinned-live-fact]");
          if (fact) {
            fact.textContent = state.enabled ? control.dataset.enabledLabel : control.dataset.disabledLabel;
            fact.dataset.state = state.enabled ? "on" : "off";
          }
        }
      };
      state.render = renderState;
      const schedule = () => {
        if (state.timer) window.clearInterval(state.timer);
        state.seconds = 5;
        state.timer = state.enabled ? window.setInterval(() => {
          state.seconds -= 1;
          if (state.seconds <= 0) {
            state.seconds = 5;
            refresh(scope, state);
          }
          renderState();
        }, 1000) : null;
      };
      const onToggle = () => {
        state.enabled = !state.enabled;
        state.failed = false;
        if (!state.enabled) state.pending?.abort();
        renderState();
        schedule();
        if (state.enabled) refresh(scope, state);
      };
      control.addEventListener("click", onToggle);
      renderState();
      schedule();
      cleanups.push(() => {
        control.removeEventListener("click", onToggle);
        if (state.timer) window.clearInterval(state.timer);
        state.pending?.abort();
      });
    });

    const detailsURL = (element, range) => {
      const url = new URL(element.dataset.applicationDetailUrl, location.href);
      url.searchParams.set("range", range);
      return url.href;
    };
    const loadDetails = async (element, range = "1h", force = false) => {
      const url = detailsURL(element, range);
      if (!force && detailCache.has(url)) return detailCache.get(url);
      if (pendingDetails.has(url)) return pendingDetails.get(url);
      const controller = new AbortController();
      const request = fetch(url, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal
      }).then(async response => {
        if (!response.ok) {
          const error = await response.json().catch(() => null);
          const code = error?.error?.code || "";
          throw new Error(applicationWords().requestErrors[code] || applicationWords().loadFailed);
        }
        const payload = await response.json();
        detailCache.set(url, payload);
        return payload;
      }).finally(() => pendingDetails.delete(url));
      request.controller = controller;
      pendingDetails.set(url, request);
      return request;
    };

    const selectDetailTab = tabName => {
      detailTabs.forEach(tab => {
        const selected = tab.dataset.applicationDetailTab === tabName;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
      });
      detailPanels.forEach(panel => {
        panel.hidden = panel.dataset.applicationDetailPanel !== tabName;
      });
    };

    const markDetailFetched = () => {
      const value = new Intl.DateTimeFormat(locale(), {
        hour: "2-digit", minute: "2-digit", second: "2-digit"
      }).format(new Date());
      detailTimes.forEach(time => {
        time.dateTime = new Date().toISOString();
        time.textContent = value;
      });
    };

    const renderDrawerDetails = (payload, range) => {
      if (activeMode === "pinned" && historyOutput) historyOutput.innerHTML = renderApplicationHistory(payload);
      if (runtimeOutput) runtimeOutput.innerHTML = renderApplicationRuntime(payload);
      drawerHost.querySelectorAll("[data-application-range]").forEach(button => {
        button.setAttribute("aria-pressed", String(button.dataset.applicationRange === range));
      });
      markDetailFetched();
      renderIcons(drawerHost);
      localizeTimes(drawerHost);
    };

    const drawerErrorMarkup = error =>
      `<div class="application-detail-error" role="alert"><span data-lucide="triangle-alert" aria-hidden="true"></span><div><strong>${escapeMarkup(applicationWords().loadFailed)}</strong><p>${escapeMarkup(error?.message || "")}</p><button class="button button--compact" type="button" data-application-detail-retry>${escapeMarkup(applicationWords().retry)}</button></div></div>`;

    const showDrawerError = error => {
      const markup = drawerErrorMarkup(error);
      if (activeMode === "pinned" && historyOutput) historyOutput.innerHTML = markup;
      if (runtimeOutput) runtimeOutput.innerHTML = markup;
      renderIcons(drawerHost);
    };

    const setDrawerLoading = () => {
      if (activeMode === "pinned" && historyOutput) historyOutput.innerHTML = applicationDetailLoading();
      if (runtimeOutput) runtimeOutput.innerHTML = applicationDetailLoading();
      renderIcons(drawerHost);
    };

    const updateDrawerHeader = row => {
      const values = {
        "[data-application-drawer-name]": row.dataset.applicationName,
        "[data-application-drawer-kind]": row.dataset.applicationKindLabel,
        "[data-application-drawer-technical]": row.dataset.applicationTechnical,
        "[data-application-drawer-status]": row.dataset.applicationStatus,
        "[data-application-drawer-cpu]": row.dataset.applicationCpu,
        "[data-application-drawer-memory]": row.dataset.applicationMemory,
        "[data-application-drawer-io]": row.dataset.applicationIo,
      };
      Object.entries(values).forEach(([selector, value]) => {
        const target = drawerHost.querySelector(selector);
        if (target) target.textContent = value || applicationWords().empty;
      });
      const status = drawerHost.querySelector("[data-application-drawer-status]");
      if (status) status.dataset.state = row.dataset.applicationRunning === "true" ? "running" : "stopped";
      const logsLink = drawerHost.querySelector("[data-application-drawer-logs]");
      if (logsLink) {
        logsLink.hidden = !row.dataset.applicationLogUrl;
        if (row.dataset.applicationLogUrl) logsLink.href = row.dataset.applicationLogUrl;
      }
    };

    const loadDrawerDetails = async (force = false) => {
      if (!opener || !drawerHost?.classList.contains("is-open")) return;
      const requestToken = ++drawerRequestToken;
      const refreshButtons = drawerHost.querySelectorAll("[data-application-detail-refresh]");
      refreshButtons.forEach(button => {
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
      });
      setDrawerLoading();
      try {
        const payload = await loadDetails(opener, activeRange, force);
        if (requestToken === drawerRequestToken && drawerHost.classList.contains("is-open")) {
          renderDrawerDetails(payload, activeRange);
        }
      } catch (error) {
        if (requestToken === drawerRequestToken && drawerHost.classList.contains("is-open")) showDrawerError(error);
      } finally {
        if (requestToken === drawerRequestToken) {
          refreshButtons.forEach(button => {
            button.disabled = false;
            button.removeAttribute("aria-busy");
          });
        }
      }
    };

    const openDrawer = row => {
      if (!drawerHost || !drawer) return;
      opener = row;
      activeMode = row.dataset.applicationMode === "runtime" ? "runtime" : "pinned";
      activeRange = activeMode === "runtime" ? "15m" : "1h";
      drawerHost.dataset.applicationId = row.dataset.applicationId;
      drawerHost.dataset.applicationMode = activeMode;
      updateDrawerHeader(row);
      if (drawerNavigation) drawerNavigation.hidden = activeMode === "runtime";
      selectDetailTab(activeMode === "runtime" ? "runtime" : "history");
      root.querySelectorAll("[data-application-row]").forEach(candidate => candidate.classList.toggle("is-selected", candidate === row));
      drawerHost.setAttribute("aria-hidden", "false");
      drawerHost.classList.add("is-open");
      const scrollRegion = drawerHost.querySelector(".application-drawer__scroll");
      if (scrollRegion) scrollRegion.scrollTop = 0;
      document.body.style.overflow = "hidden";
      loadDrawerDetails(true);
      window.setTimeout(() => drawerHost.querySelector(".application-drawer__close")?.focus(), 180);
    };

    const closeDrawer = (restoreFocus = true) => {
      if (!drawerHost?.classList.contains("is-open")) return;
      drawerRequestToken += 1;
      drawerHost.classList.remove("is-open");
      drawerHost.setAttribute("aria-hidden", "true");
      document.body.style.overflow = "";
      root.querySelectorAll("[data-application-row]").forEach(candidate => candidate.classList.remove("is-selected"));
      if (restoreFocus && opener?.isConnected) opener.focus();
    };

    const onApplicationsClick = async event => {
      const copyButton = event.target.closest("[data-copy-runtime-command]");
      if (copyButton) {
        const command = copyButton.closest("dd")?.querySelector("[data-runtime-command]")?.textContent || "";
        const original = copyButton.innerHTML;
        try {
          await copyTextToClipboard(command.trim());
          copyButton.textContent = copyButton.dataset.copiedLabel;
          window.setTimeout(() => {
            copyButton.innerHTML = original;
          }, 1500);
        } catch {
          copyButton.focus();
        }
        return;
      }
      if (event.target.closest("[data-application-drawer-close]")) {
        closeDrawer();
        return;
      }
      if (event.target.closest("[data-application-detail-retry]")) {
        loadDrawerDetails(true);
        return;
      }
      if (event.target.closest("[data-application-detail-refresh]")) {
        loadDrawerDetails(true);
        return;
      }
      const range = event.target.closest("[data-application-range]");
      if (range) {
        activeRange = range.dataset.applicationRange;
        selectDetailTab("history");
        loadDrawerDetails(true);
        return;
      }
      const tab = event.target.closest("[data-application-detail-tab]");
      if (tab) {
        selectDetailTab(tab.dataset.applicationDetailTab);
        return;
      }
      const row = event.target.closest("[data-application-row]");
      if (row && !event.target.closest("a,button,input,select,textarea,form,summary,details")) openDrawer(row);
    };

    const onApplicationsKeydown = event => {
      if (event.key === "Escape" && drawerHost?.classList.contains("is-open")) {
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (event.key === "Tab" && drawerHost?.classList.contains("is-open")) {
        const focusable = Array.from(drawer.querySelectorAll("button:not([disabled]),a[href],[tabindex]:not([tabindex='-1'])"))
          .filter(element => !element.hidden && element.getClientRects().length > 0);
        if (focusable.length) {
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && (event.target === first || !drawer.contains(event.target))) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && event.target === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }
      const row = event.target.closest("[data-application-row]");
      if (row && event.target === row && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        openDrawer(row);
      }
      const tab = event.target.closest("[data-application-detail-tab]");
      if (tab && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        const tabs = Array.from(tab.parentElement.querySelectorAll("[data-application-detail-tab]"));
        const next = tabs[(tabs.indexOf(tab) + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
        next.focus();
        next.click();
      }
    };
    root.addEventListener("click", onApplicationsClick);
    root.addEventListener("keydown", onApplicationsKeydown);
    cleanups.push(() => {
      root.removeEventListener("click", onApplicationsClick);
      root.removeEventListener("keydown", onApplicationsKeydown);
      closeDrawer(false);
      pendingDetails.forEach(request => request.controller?.abort());
      pendingDetails.clear();
    });
  }

  function initOverviewDrawer(cleanups) {
    const root = document.querySelector("[data-host-overview]");
    const host = root?.querySelector("[data-overview-drawer]");
    if (!root || !host) return;
    const sheet = host.querySelector(".overview-drawer");
    const kicker = host.querySelector("[data-overview-drawer-kicker]");
    const title = host.querySelector("[data-overview-drawer-title]");
    const fullLink = host.querySelector("[data-overview-drawer-full]");
    const form = host.querySelector("[data-overview-node-form]");
    const formError = host.querySelector("[data-overview-node-form-error]");
    const nodeDanger = host.querySelector("[data-overview-node-danger]");
    const content = host.querySelector("[data-overview-drawer-content]");
    if (!sheet || !content) return;
    let opener = null;
    let requestToken = 0;
    let lastRunsURL = "";
    const controller = new AbortController();

    const closeDrawer = (restoreFocus = true) => {
      if (!host.classList.contains("is-open")) return;
      requestToken += 1;
      host.classList.remove("is-open");
      host.setAttribute("aria-hidden", "true");
      document.body.style.overflow = "";
      if (restoreFocus && opener?.isConnected) opener.focus();
    };

    const openDrawer = (mode, trigger) => {
      opener = trigger;
      const isForm = mode === "form";
      if (kicker) kicker.textContent = isForm ? host.dataset.formKicker || "" : host.dataset.runsKicker || "";
      if (title) title.textContent = isForm ? host.dataset.formTitle || "" : host.dataset.runsKicker || "";
      if (fullLink) fullLink.hidden = isForm;
      if (form) form.hidden = !isForm;
      if (nodeDanger) nodeDanger.hidden = !isForm;
      content.hidden = isForm;
      if (isForm && formError) {
        formError.hidden = true;
        formError.textContent = "";
      }
      host.setAttribute("aria-hidden", "false");
      host.classList.add("is-open");
      document.body.style.overflow = "hidden";
      window.setTimeout(() => host.querySelector(".overview-drawer__close")?.focus(), 180);
    };

    const drawerLoading = () =>
      `<div class="overview-drawer__loading" role="status"><span data-lucide="loader-circle" aria-hidden="true"></span><p>${escapeMarkup(words().loading)}</p></div>`;
    const drawerError = message =>
      `<div class="overview-drawer__error" role="alert"><span data-lucide="triangle-alert" aria-hidden="true"></span><p>${escapeMarkup(message)}</p><button class="button button--compact" type="button" data-overview-drawer-retry>${escapeMarkup(words().retry)}</button></div>`;

    const importContent = async main => {
      const purify = await loadScriptAsset("/assets/purify.min.js", () => window.DOMPurify);
      if (!purify?.sanitize) throw new Error(words().loadFailed);
      return purify.sanitize(main.innerHTML, { RETURN_DOM_FRAGMENT: true });
    };

    const loadRuns = async url => {
      const token = ++requestToken;
      lastRunsURL = url;
      if (fullLink) fullLink.href = url;
      content.innerHTML = drawerLoading();
      renderIcons(content);
      try {
        const result = await fetchDocument(url, { cache: "no-store", signal: controller.signal });
        if (token !== requestToken || !host.classList.contains("is-open")) return;
        const main = result.document?.querySelector("main");
        if (!result.response.ok || !main) throw new Error(words().loadFailed);
        const heading = main.querySelector("h1");
        if (title && heading?.textContent.trim()) title.textContent = heading.textContent.trim();
        main.querySelector(".page-heading")?.remove();
        const fragment = await importContent(main);
        if (token !== requestToken || !host.classList.contains("is-open")) return;
        content.replaceChildren(fragment);
        renderIcons(content);
        localizeTimes(content);
      } catch (error) {
        if (error.name === "AbortError" || token !== requestToken || !host.classList.contains("is-open")) return;
        content.innerHTML = drawerError(error?.message || words().loadFailed);
        renderIcons(content);
      }
    };

    const submitNodeForm = async event => {
      if (!form || event.target !== form) return;
      event.preventDefault();
      const submitButton = form.querySelector('button[type="submit"]');
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.setAttribute("aria-busy", "true");
      }
      const showError = message => {
        if (!formError) return;
        formError.textContent = message;
        formError.hidden = false;
      };
      if (formError) {
        formError.hidden = true;
        formError.textContent = "";
      }
      try {
        const result = await fetchDocument(form.action, {
          method: "POST", body: new FormData(form), signal: controller.signal
        });
        if (result.response.ok) {
          form.reset();
          closeDrawer(false);
          navigate(safeInternalURL(result.response.url, "/monitor"), true);
          return;
        }
        const message = result.document?.querySelector(".page-error")?.textContent.trim() ||
          result.text?.trim() || words().submitFailed;
        showError(message);
      } catch (error) {
        if (error.name !== "AbortError") showError(words().submitFailed);
      } finally {
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.removeAttribute("aria-busy");
        }
      }
    };

    const onOverviewClick = event => {
      if (event.target.closest("[data-overview-drawer-close]")) {
        closeDrawer();
        return;
      }
      if (event.target.closest("[data-overview-drawer-retry]")) {
        if (lastRunsURL) loadRuns(lastRunsURL);
        return;
      }
      const link = event.target.closest("a[href]");
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      let destination;
      try { destination = new URL(link.href, location.href); } catch { return; }
      if (destination.origin !== location.origin) return;
      if (content.contains(link)) {
        // 抽屉内的 Run 链接继续留在抽屉中加载，其余链接走常规 pjax。
        if (destination.pathname === "/history/runs" || destination.pathname.startsWith("/history/runs/")) {
          event.preventDefault();
          loadRuns(destination.pathname + destination.search);
        }
        return;
      }
      if (link.closest("[data-overview-drawer]")) return;
      const nodeFormPath = destination.pathname === "/monitor/nodes/new" ||
        /^\/monitor\/nodes\/[^/]+\/edit$/.test(destination.pathname);
      if (form && nodeFormPath) {
        event.preventDefault();
        openDrawer("form", link);
        return;
      }
      const runsTrigger = destination.pathname === "/history/runs" ||
        (destination.pathname.startsWith("/history/runs/") && link.closest("[data-active-runs]"));
      if (runsTrigger) {
        event.preventDefault();
        openDrawer("runs", link);
        loadRuns(destination.pathname + destination.search);
      }
    };

    const onOverviewKeydown = event => {
      if (!host.classList.contains("is-open")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (event.key === "Tab") {
        const focusable = Array.from(sheet.querySelectorAll("button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])"))
          .filter(element => !element.hidden && element.getClientRects().length > 0);
        if (focusable.length) {
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && (event.target === first || !sheet.contains(event.target))) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && event.target === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }
    };

    root.addEventListener("click", onOverviewClick);
    root.addEventListener("keydown", onOverviewKeydown);
    form?.addEventListener("submit", submitNodeForm);
    cleanups.push(() => {
      root.removeEventListener("click", onOverviewClick);
      root.removeEventListener("keydown", onOverviewKeydown);
      form?.removeEventListener("submit", submitNodeForm);
      controller.abort();
      closeDrawer(false);
    });
  }

  function initRun(cleanups) {
    const root = document.querySelector("[data-run-events-url]");
    if (!root) return;
    const log = root.querySelector("[data-run-log]");
    const historySentinel = root.querySelector("[data-run-history-sentinel]");
    const jumpToTop = root.querySelector("[data-run-jump-top]");
    const jumpToBottom = root.querySelector("[data-run-jump-bottom]");
    const scrollLog = (event, top) => {
      event.preventDefault();
      if (!log) return;
      log.scrollTo({ top, behavior: "auto" });
      log.focus({ preventScroll: true });
    };
    const handleJumpToTop = event => {
      scrollLog(event, 0);
      loadHistory(false, true);
    };
    const handleJumpToBottom = event => scrollLog(event, log?.scrollHeight || 0);
    const showLatestLog = () => { if (log) log.scrollTop = log.scrollHeight; };
    jumpToTop?.addEventListener("click", handleJumpToTop);
    jumpToBottom?.addEventListener("click", handleJumpToBottom);
    cleanups.push(() => {
      jumpToTop?.removeEventListener("click", handleJumpToTop);
      jumpToBottom?.removeEventListener("click", handleJumpToBottom);
    });
    const state = root.querySelector("[data-run-live-state]");
    const idle = root.querySelector("[data-run-log-idle]");
    const duration = root.querySelector("[data-run-duration]");
    const pause = root.querySelector("[data-run-pause]");
    const pauseLabel = pause?.querySelector("[data-run-pause-label]");
    let paused = false;
    let completed = false;
    let buffer = [];
    let lastSequence = 0;
    let before = "";
    let hasMore = true;
    let historyLoading = false;
    let source = null;
    let lastLogAt = null;
    let idleTimer = null;
    let disposed = false;
    const startedAt = root.dataset.runStartedAt ? new Date(root.dataset.runStartedAt) : null;
    let finishedAt = root.dataset.runFinishedAt ? new Date(root.dataset.runFinishedAt) : null;
    const formatElapsed = seconds => {
      const value = Math.max(0, Math.floor(seconds));
      if (value < 60) return `${value}${words().secondShort}`;
      const minutes = Math.floor(value / 60);
      if (minutes < 60) return `${minutes}${words().minuteShort} ${value % 60}${words().secondShort}`;
      const hours = Math.floor(minutes / 60);
      return `${hours}${words().hourShort} ${minutes % 60}${words().minuteShort}`;
    };
    const renderIdle = () => {
      if (!idle) return;
      if (!lastLogAt) {
        idle.textContent = idle.dataset.emptyLabel || "";
        idle.removeAttribute("datetime");
        return;
      }
      idle.dateTime = lastLogAt.toISOString();
      idle.textContent = `${idle.dataset.prefix || ""} ${formatElapsed((Date.now() - lastLogAt.getTime()) / 1000)}`.trim();
    };
    const renderDuration = () => {
      if (!duration || !startedAt || Number.isNaN(startedAt.getTime())) return;
      const end = finishedAt && !Number.isNaN(finishedAt.getTime()) ? finishedAt : new Date();
      duration.textContent = `${duration.dataset.prefix || ""} ${formatElapsed((end.getTime() - startedAt.getTime()) / 1000)}`.trim();
    };
    const markLastLog = payload => {
      const parsed = payload?.time ? new Date(payload.time) : new Date();
      if (!Number.isNaN(parsed.getTime()) && (!lastLogAt || parsed > lastLogAt)) {
        lastLogAt = parsed;
        renderIdle();
      }
    };
    if (idle) {
      renderIdle();
      renderDuration();
      idleTimer = window.setInterval(() => { renderIdle(); renderDuration(); }, 1000);
    }
    const createEntry = payload => {
      const sequence = Number(payload.sequence);
      const span = document.createElement("span");
      if (Number.isSafeInteger(sequence) && sequence > 0) span.dataset.sequence = String(sequence);
      span.dataset.source = payload.source || "stdout";
      span.dataset.severity = payload.severity || "normal";
      if (payload.encodingError) span.dataset.encodingError = "true";
      span.textContent = payload.text || "";
      return span;
    };
    const append = payload => {
      const sequence = Number(payload.sequence);
      if (Number.isSafeInteger(sequence) && sequence > 0) {
        if (sequence <= lastSequence) return;
        lastSequence = sequence;
      }
      log.append(createEntry(payload));
      markLastLog(payload);
      showLatestLog();
    };
    const loadHistory = async (initial, pinToTop = false) => {
      if (!log || !historySentinel || historyLoading || (!initial && !hasMore)) return;
      historyLoading = true;
      log.setAttribute("aria-busy", "true");
      try {
        const url = new URL(root.dataset.runHistoryUrl, location.href);
        if (!initial && before) url.searchParams.set("before", before);
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
        const page = await response.json();
        const entries = Array.isArray(page.events) ? page.events : [];
        before = page.before ? String(page.before) : "";
        hasMore = Boolean(page.hasMore);
        const fragment = document.createDocumentFragment();
        entries.forEach(entry => fragment.append(createEntry(entry)));
        if (initial) {
          historySentinel.after(fragment);
          if (entries.length) lastSequence = Number(entries[entries.length - 1].sequence) || 0;
          if (entries.length) markLastLog(entries[entries.length - 1]);
          showLatestLog();
        } else if (entries.length) {
          const previousHeight = log.scrollHeight;
          historySentinel.after(fragment);
          if (pinToTop) log.scrollTop = 0;
          else log.scrollTop += log.scrollHeight - previousHeight;
        }
      } finally {
        historyLoading = false;
        log.removeAttribute("aria-busy");
      }
    };
    const finishPauseControl = () => {
      pause?.remove();
      root._toggleLogPause = null;
    };
    const connect = () => {
      if (disposed || !window.EventSource) return;
      const eventsURL = new URL(root.dataset.runEventsUrl, location.href);
      eventsURL.searchParams.set("after", String(lastSequence));
      source = new EventSource(eventsURL);
      source.addEventListener("open", () => { if (state) state.textContent = words().connected; });
      source.addEventListener("output", event => {
        const payload = { ...JSON.parse(event.data), sequence: Number(event.lastEventId) };
        if (paused) {
          markLastLog(payload);
          buffer.push(payload);
        } else {
          append(payload);
        }
      });
      source.addEventListener("complete", event => {
        completed = true;
        if (!finishedAt) finishedAt = new Date();
        renderDuration();
        source?.close();
        if (state) state.textContent = words().complete;
        const status = root.querySelector("[data-run-status]");
        if (status) {
          const runState = event.data.trim();
          const dot = document.createElement("span");
          dot.className = "status-dot";
          dot.setAttribute("aria-hidden", "true");
          status.dataset.state = runState;
          status.replaceChildren(dot, document.createTextNode(words().statuses[runState] || runState));
        }
        root.querySelector("[data-run-stop-form]")?.remove();
        if (!paused || buffer.length === 0) finishPauseControl();
      });
      source.addEventListener("error", () => { if (state && source?.readyState !== EventSource.CLOSED) state.textContent = words().disconnected; });
    };
    const toggle = () => {
      if (completed && !paused) return;
      paused = !paused;
      if (pause) {
        if (pauseLabel) pauseLabel.textContent = paused ? pause.dataset.resumeLabel : pause.dataset.pauseLabel;
        pause.querySelector("svg")?.replaceWith(makeIcon(paused ? "play" : "pause"));
      }
      if (!paused) {
        buffer.forEach(append);
        buffer = [];
        if (completed) finishPauseControl();
      }
    };
    pause?.addEventListener("click", toggle);
    const onScroll = event => { if (event.isTrusted && log.scrollTop < 48) loadHistory(false); };
    log?.addEventListener("scroll", onScroll, { passive: true });
    root._toggleLogPause = toggle;
    loadHistory(true).then(connect).catch(() => {
      if (state) state.textContent = words().disconnected;
      log?.removeAttribute("aria-busy");
    });
    cleanups.push(() => {
      disposed = true;
      source?.close();
      if (idleTimer) window.clearInterval(idleTimer);
      log?.removeEventListener("scroll", onScroll);
      pause?.removeEventListener("click", toggle);
      if (root._toggleLogPause === toggle) root._toggleLogPause = null;
    });
  }

  function initStatus() {
    const attention = document.querySelector("[data-shell-attention]");
    if (!attention) return;
    const empty = attention.querySelector("[data-shell-attention-empty]");
    const host = attention.querySelector('[data-shell-attention-item="host"]');
    const runs = attention.querySelector('[data-shell-attention-item="runs"]');
    const websites = attention.querySelector('[data-shell-attention-item="websites"]');
    const applications = attention.querySelector('[data-shell-attention-item="applications"]');
    const issueSummary = attention.querySelector("[data-shell-issue-summary]");
    const issueCount = issueSummary?.querySelector("[data-shell-issue-count]");
    const issueIcon = issueSummary?.querySelector("[data-shell-issue-icon]");
    const setVisible = (item, visible) => {
      if (item) item.hidden = !visible;
      return visible;
    };
    const updateWebsiteStatus = data => {
      const down = Math.max(0, Number(data.websiteDown) || 0);
      const verifying = Math.max(0, Number(data.websiteVerifying) || 0);
      if (!websites) return down > 0 || verifying > 0;
      websites.dataset.state = data.websiteState;
      websites.dataset.down = String(down);
      websites.dataset.verifying = String(verifying);
      const primary = websites.querySelector("[data-shell-website-primary]");
      const secondary = websites.querySelector("[data-shell-website-secondary]");
      if (down > 0) {
        if (primary) primary.textContent = `${down} ${down === 1 ? words().websiteDownOne : words().websiteDownMany}`;
        if (secondary) secondary.textContent = `${verifying} ${verifying === 1 ? words().websiteVerifyingOne : words().websiteVerifyingMany}`;
      } else if (verifying > 0) {
        if (primary) primary.textContent = `${verifying} ${verifying === 1 ? words().websiteVerifyingOne : words().websiteVerifyingMany}`;
        if (secondary) secondary.textContent = words().websiteNoConfirmedFailure;
      }
      return setVisible(websites, down > 0 || verifying > 0);
    };
    const update = async () => {
      try {
        const response = await fetch("/monitor/status", { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json();
        const currentIssueCount = Math.max(0, Number(data.issueCount) || 0)
          + Math.max(0, Number(data.websiteDown) || 0)
          + Math.max(0, Number(data.stoppedPinnedApplications) || 0)
          + Math.max(0, Number(data.applicationIssueCount) || 0);
        if (issueSummary) {
          const state = currentIssueCount > 0 ? "attention" : "current";
          const label = `${attention.dataset.currentErrorsLabel || "Current errors"}: ${currentIssueCount}`;
          issueSummary.dataset.state = state;
          issueSummary.setAttribute("aria-label", label);
          issueSummary.title = label;
          if (issueCount) {
            issueCount.textContent = String(currentIssueCount);
            issueCount.hidden = currentIssueCount === 0;
          }
          if (issueIcon?.dataset.lucide !== (currentIssueCount > 0 ? "triangle-alert" : "circle-check")) {
            replaceIconHost(issueIcon, currentIssueCount > 0 ? "triangle-alert" : "circle-check");
          }
        }
        let visibleCount = 0;
        if (host) {
          const hostVisible = data.state !== "current";
          host.dataset.state = data.state;
          const strong = host.querySelector("[data-shell-host-primary]");
          const small = host.querySelector("[data-shell-host-secondary]");
          if (strong) strong.textContent = words()[data.state] || data.state;
          if (small) small.textContent = attention.dataset.environment || small.textContent;
          if (setVisible(host, hostVisible)) visibleCount += 1;
        }
        const activeRuns = Math.max(0, Number(data.activeRuns) || 0);
        if (runs) {
          const activeRunID = typeof data.activeRunId === "string" ? data.activeRunId.trim() : "";
          runs.href = activeRuns === 1 && activeRunID
            ? `/history/runs/${encodeURIComponent(activeRunID)}`
            : "/history/runs";
          const primary = runs.querySelector("[data-shell-runs-primary]");
          if (primary) primary.textContent = `${activeRuns} ${attention.dataset.activeRunsLabel || words().activeRuns}`;
          if (setVisible(runs, activeRuns > 0)) visibleCount += 1;
        }
        if (updateWebsiteStatus(data)) visibleCount += 1;
        if (applications) {
          const stopped = Math.max(0, Number(data.stoppedPinnedApplications) || 0);
          const issues = Math.max(0, Number(data.applicationIssueCount) || 0);
          const primary = applications.querySelector("[data-shell-applications-primary]");
          const secondary = applications.querySelector("[data-shell-applications-secondary]");
          applications.dataset.state = issues > 0 ? "attention" : "stale";
          if (primary) {
            primary.textContent = stopped > 0
              ? `${attention.dataset.stoppedPinnedLabel || "Stopped pinned applications"} ${stopped}`
              : attention.dataset.applicationAttentionLabel || "Application observation needs attention";
          }
          if (secondary) {
            secondary.textContent = issues > 0
              ? `${attention.dataset.applicationIssuesLabel || "Application collection issues"} ${issues}`
              : attention.dataset.reviewApplicationsLabel || "Review pinned applications";
          }
          if (setVisible(applications, stopped > 0 || issues > 0)) visibleCount += 1;
        }
        if (empty) empty.hidden = visibleCount > 0;
      } catch { /* status remains at last known value */ }
    };
    const timer = window.setInterval(update, 30000);
    window.addEventListener("pagehide", () => window.clearInterval(timer), { once: true });
  }

  function setControlIcon(target, name) {
    if (target) target.replaceChildren(makeIcon(name));
  }

  function initPasswordControls(root = document, cleanups = []) {
    root.querySelectorAll("[data-password-value]").forEach(container => {
      const content = container.querySelector("[data-password-content]");
      const mask = container.querySelector("[data-password-mask]");
      const toggle = container.querySelector("[data-toggle-password]");
      const toggleIcon = container.querySelector("[data-password-toggle-icon]");
      if (!content || !mask || !toggle) return;

      container.hidden = false;

      const onToggle = () => {
        const reveal = content.hidden;
        content.hidden = !reveal;
        mask.hidden = reveal;
        toggle.setAttribute("aria-expanded", String(reveal));
        toggle.setAttribute("aria-label", reveal ? toggle.dataset.hideLabel : toggle.dataset.showLabel);
        toggle.dataset.tooltip = reveal ? toggle.dataset.hideTooltip : toggle.dataset.showTooltip;
        setControlIcon(toggleIcon, reveal ? "eye-off" : "eye");
      };
      toggle.addEventListener("click", onToggle);
      cleanups.push(() => toggle.removeEventListener("click", onToggle));
    });
  }

  function initCopyControls(root = document, cleanups = []) {
    const feedbackTimers = new Map();

    root.querySelectorAll("[data-copy-value]:not([data-copy-text])").forEach(copyButton => {
      const copyIcon = copyButton.querySelector("[data-copy-icon]");
      const label = copyButton.querySelector("[data-copy-value-label]");
      const status = copyButton.parentElement?.querySelector("[data-copy-value-status]");
      if (!copyIcon) return;

      copyButton.hidden = false;
      const reset = () => {
        copyButton.removeAttribute("data-state");
        if (label) label.textContent = copyButton.dataset.copyLabel;
        else {
          copyButton.setAttribute("aria-label", copyButton.dataset.copyLabel);
          copyButton.dataset.tooltip = copyButton.dataset.copyTooltip || copyButton.dataset.copyLabel;
        }
        setControlIcon(copyIcon, "copy");
        if (status) status.textContent = "";
        feedbackTimers.delete(copyButton);
      };
      const onCopyValue = async () => {
        if (copyButton.dataset.copying === "true") return;
        const existingTimer = feedbackTimers.get(copyButton);
        if (existingTimer) window.clearTimeout(existingTimer);
        copyButton.dataset.copying = "true";
        copyButton.setAttribute("aria-busy", "true");

        try {
          await copyTextToClipboard(copyButton.dataset.copyValue || "");
          copyButton.dataset.state = "success";
          if (label) label.textContent = copyButton.dataset.copiedLabel;
          else {
            copyButton.setAttribute("aria-label", copyButton.dataset.copiedLabel);
            copyButton.dataset.tooltip = copyButton.dataset.copiedLabel;
          }
          setControlIcon(copyIcon, "check");
          if (status) status.textContent = copyButton.dataset.copiedLabel;
        } catch {
          copyButton.dataset.state = "error";
          if (label) label.textContent = copyButton.dataset.copyFailedLabel;
          else {
            copyButton.setAttribute("aria-label", copyButton.dataset.copyFailedLabel);
            copyButton.dataset.tooltip = copyButton.dataset.copyFailedLabel;
          }
          setControlIcon(copyIcon, "triangle-alert");
          if (status) status.textContent = copyButton.dataset.copyFailedLabel;
        } finally {
          copyButton.removeAttribute("aria-busy");
          delete copyButton.dataset.copying;
        }

        const timer = window.setTimeout(reset, 1600);
        feedbackTimers.set(copyButton, timer);
      };
      copyButton.addEventListener("click", onCopyValue);
      cleanups.push(() => copyButton.removeEventListener("click", onCopyValue));
    });

    root.querySelectorAll("[data-one-time-secret]").forEach(secret => {
      const scrub = () => secret.replaceChildren();
      window.addEventListener("pagehide", scrub, { once: true });
      cleanups.push(() => window.removeEventListener("pagehide", scrub));
    });

    root.querySelectorAll("[data-copy-text]").forEach(copyButton => {
      const content = document.getElementById(copyButton.dataset.copyTarget);
      const copyIcon = copyButton.querySelector("[data-copy-icon]");
      const status = copyButton.closest("[data-copy-field]")?.querySelector("[data-copy-status]");
      if (!content || !copyIcon) return;

      copyButton.hidden = false;
      const onCopy = async () => {
        if (copyButton.dataset.copying === "true") return;
        const existingTimer = feedbackTimers.get(copyButton);
        if (existingTimer) {
          window.clearTimeout(existingTimer);
          feedbackTimers.delete(copyButton);
        }
        copyButton.dataset.copying = "true";
        copyButton.setAttribute("aria-busy", "true");

        try {
          await copyTextToClipboard(content.textContent);
          copyButton.dataset.state = "success";
          copyButton.setAttribute("aria-label", copyButton.dataset.copiedLabel);
          copyButton.dataset.tooltip = copyButton.dataset.copiedLabel;
          setControlIcon(copyIcon, "check");
          if (status) status.textContent = copyButton.dataset.copiedLabel;
        } catch {
          copyButton.dataset.state = "error";
          copyButton.setAttribute("aria-label", copyButton.dataset.copyFailedLabel);
          copyButton.dataset.tooltip = copyButton.dataset.copyFailedLabel;
          setControlIcon(copyIcon, "triangle-alert");
          if (status) status.textContent = copyButton.dataset.copyFailedLabel;
        } finally {
          copyButton.removeAttribute("aria-busy");
          delete copyButton.dataset.copying;
        }

        const timer = window.setTimeout(() => {
          copyButton.removeAttribute("data-state");
          copyButton.setAttribute("aria-label", copyButton.dataset.copyLabel);
          copyButton.dataset.tooltip = copyButton.dataset.copyTooltip;
          setControlIcon(copyIcon, "copy");
          if (status) status.textContent = "";
          feedbackTimers.delete(copyButton);
        }, 2400);
        feedbackTimers.set(copyButton, timer);
      };
      copyButton.addEventListener("click", onCopy);
      cleanups.push(() => copyButton.removeEventListener("click", onCopy));
    });

    cleanups.push(() => feedbackTimers.forEach(timer => window.clearTimeout(timer)));
  }

  function initFileDropUpload(root = document, cleanups = []) {
    root.querySelectorAll("[data-file-drop-form]").forEach(form => {
      const zone = document.getElementById(form.dataset.fileDropSurface || "");
      const input = form.querySelector(".file-drop-input");
      const title = zone?.querySelector("[data-file-drop-title]");
      const status = zone?.querySelector("[data-file-drop-status]");
      if (!zone || !input || !title || !status) return;

      let dragDepth = 0;
      const isFileDrag = dataTransfer => Array.from(dataTransfer?.types || []).includes("Files");
      const setState = (state, nextTitle, nextDescription) => {
        if (state) zone.dataset.state = state;
        else zone.removeAttribute("data-state");
        title.textContent = nextTitle;
        status.textContent = nextDescription;
      };
      const resetState = () => setState("", "", "");
      const showError = message => setState("error", form.dataset.errorTitle, message);
      const readEntryFile = entry => new Promise((resolve, reject) => entry.file(resolve, reject));
      const readDirectoryEntries = reader => new Promise((resolve, reject) => {
        const entries = [];
        const readNext = () => reader.readEntries(batch => {
          if (!batch.length) {
            resolve(entries);
            return;
          }
          entries.push(...batch);
          readNext();
        }, reject);
        readNext();
      });
      const collectDroppedFiles = async dataTransfer => {
        const collected = [];
        const collectEntry = async (entry, parent = "") => {
          const relativePath = parent ? `${parent}/${entry.name}` : entry.name;
          if (entry.isFile) {
            collected.push({ file: await readEntryFile(entry), relativePath });
            if (collected.length > 100) throw new RangeError("too many dropped files");
            return;
          }
          if (!entry.isDirectory) return;
          const children = await readDirectoryEntries(entry.createReader());
          for (const child of children) await collectEntry(child, relativePath);
        };
        // Capture handles synchronously: browsers may protect the drag data
        // store as soon as this drop event returns while traversal is async.
        const sources = Array.from(dataTransfer?.items || [])
          .filter(item => item.kind === "file")
          .map(item => typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : item.getAsFile?.())
          .filter(Boolean);
        for (const source of sources) {
          if (source.isFile || source.isDirectory) await collectEntry(source);
          else collected.push({ file: source, relativePath: source.name });
        }
        if (!collected.length) {
          return Array.from(dataTransfer?.files || []).map(file => ({ file, relativePath: file.name }));
        }
        return collected;
      };
      const submitFiles = (files, dropped = null) => {
        if (!files?.length) return;
        if (form.getAttribute("aria-busy") === "true") return;
        if (files.length > 100) {
          input.value = "";
          showError(form.dataset.countError);
          return;
        }
        if (dropped) droppedFolderUploads.set(form, dropped);
        setState("uploading", form.dataset.uploadingTitle, form.dataset.uploadingDescription);
        form.setAttribute("aria-busy", "true");
        window.requestAnimationFrame(() => form.requestSubmit());
      };

      const onDragEnter = event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepth += 1;
        setState("active", form.dataset.activeTitle, form.dataset.activeDescription);
      };
      const onDragOver = event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      };
      const onDragLeave = event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) resetState();
      };
      const onDrop = async event => {
        if (!isFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepth = 0;
        let dropped;
        try {
          dropped = await collectDroppedFiles(event.dataTransfer);
        } catch (error) {
          input.value = "";
          showError(error instanceof RangeError ? form.dataset.countError : form.dataset.inputError);
          return;
        }
        if (!dropped.length) {
          showError(form.dataset.inputError);
          return;
        }
        try {
          const transfer = new DataTransfer();
          dropped.forEach(({ file }) => transfer.items.add(file));
          input.files = transfer.files;
        } catch {
          showError(form.dataset.inputError);
          return;
        }
        if (input.files.length !== dropped.length) {
          input.value = "";
          showError(form.dataset.inputError);
          return;
        }
        submitFiles(input.files, dropped);
      };
      const onChange = () => {
        droppedFolderUploads.delete(form);
        submitFiles(input.files);
      };
      const onCancelled = () => {
        droppedFolderUploads.delete(form);
        input.value = "";
        resetState();
      };
      const onFailed = event => {
        droppedFolderUploads.delete(form);
        showError(event.detail?.message || form.dataset.inputError);
      };
      const onProgress = event => {
        const detail = event.detail || {};
        if (detail.phase === "committing") {
          setState("uploading", form.dataset.uploadingTitle, locale() === "zh-CN" ? "传输完成，正在校验并提交整个批次…" : "Transfer complete. Validating and committing the batch…");
          return;
        }
        const label = detail.name ? `${detail.name} (${detail.index}/${detail.count})` : `${detail.count || 0} files`;
        setState("uploading", form.dataset.uploadingTitle, `${detail.percent || 0}% · ${label}`);
      };
      const preventFileNavigation = event => {
        if (!isFileDrag(event.dataTransfer) || zone.contains(event.target)) return;
        event.preventDefault();
      };

      zone.addEventListener("dragenter", onDragEnter);
      zone.addEventListener("dragover", onDragOver);
      zone.addEventListener("dragleave", onDragLeave);
      zone.addEventListener("drop", onDrop);
      input.addEventListener("change", onChange);
      form.addEventListener("file-upload-cancelled", onCancelled);
      form.addEventListener("file-upload-failed", onFailed);
      form.addEventListener("file-upload-progress", onProgress);
      document.addEventListener("dragover", preventFileNavigation);
      document.addEventListener("drop", preventFileNavigation);
      cleanups.push(() => {
        zone.removeEventListener("dragenter", onDragEnter);
        zone.removeEventListener("dragover", onDragOver);
        zone.removeEventListener("dragleave", onDragLeave);
        zone.removeEventListener("drop", onDrop);
        input.removeEventListener("change", onChange);
        form.removeEventListener("file-upload-cancelled", onCancelled);
        form.removeEventListener("file-upload-failed", onFailed);
        form.removeEventListener("file-upload-progress", onProgress);
        document.removeEventListener("dragover", preventFileNavigation);
        document.removeEventListener("drop", preventFileNavigation);
      });
    });
  }

  function initFileVisibilityToggle(root = document, cleanups = []) {
    root.querySelectorAll("[data-file-hidden-toggle]").forEach(toggle => {
      const form = toggle.closest("form");
      if (!form) return;
      const onChange = () => {
        if (form.getAttribute("aria-busy") === "true") return;
        form.dataset.focusAfterNavigation = "[data-file-hidden-toggle]";
        form.requestSubmit(form.querySelector("[data-search-submit]"));
      };
      toggle.addEventListener("change", onChange);
      cleanups.push(() => toggle.removeEventListener("change", onChange));
    });
  }

  function initFileSelection(root = document, cleanups = []) {
    const toolbar = root.querySelector("[data-file-selection]");
    const table = root.querySelector("[data-file-table]");
    if (!toolbar || !table) return;

    const start = toolbar.querySelector("[data-file-selection-start]");
    const actions = toolbar.querySelector("[data-file-selection-actions]");
    const count = toolbar.querySelector("[data-file-selection-count]");
    const copy = toolbar.querySelector("[data-file-selection-copy]");
    const copyLabel = toolbar.querySelector("[data-file-selection-copy-label]");
    const download = toolbar.querySelector("[data-file-selection-download]");
    const move = toolbar.querySelector("[data-file-selection-move]");
    const trash = toolbar.querySelector("[data-file-selection-trash]");
    const clear = toolbar.querySelector("[data-file-selection-clear]");
    const cancel = toolbar.querySelector("[data-file-selection-cancel]");
    const status = toolbar.querySelector("[data-file-selection-status]");
    const selectAll = table.querySelector("[data-file-select-all]");
    const rows = Array.from(table.querySelectorAll("[data-file-selection-row]"));
    const checks = rows.map(row => row.querySelector("[data-file-select]"));
    const downloadForm = root.querySelector("[data-file-batch-download-form]");
    const trashForm = root.querySelector("[data-file-batch-trash-form]");
    const trashSubmit = trashForm?.querySelector("[data-file-batch-trash-submit]");
    const moveDialog = root.querySelector("[data-file-batch-move-dialog]");
    const moveForm = moveDialog?.querySelector("[data-file-batch-move-form]");
    const moveClose = Array.from(moveDialog?.querySelectorAll("[data-file-batch-move-close]") || []);
    let lastCheckedIndex = -1;
    let copyFeedbackTimer = 0;
    const copyDefaultLabel = copyLabel?.textContent || "";

    const selectedRows = () => rows.filter((_, index) => checks[index]?.checked);
    const update = () => {
      const selected = selectedRows();
      rows.forEach((row, index) => row.setAttribute("aria-selected", checks[index]?.checked ? "true" : "false"));
      if (count) count.textContent = String(selected.length);
      if (copy) copy.disabled = selected.length === 0;
      if (download) download.disabled = selected.length === 0;
      const mutableSelection = selected.length > 0 && selected.every(row => row.dataset.fileMutable === "true");
      if (move) move.disabled = !mutableSelection;
      if (trash) trash.disabled = !mutableSelection;
      if (clear) clear.disabled = selected.length === 0;
      if (selectAll) {
        selectAll.checked = selected.length > 0 && selected.length === rows.length;
        selectAll.indeterminate = selected.length > 0 && selected.length < rows.length;
      }
    };
    const enter = () => {
      toolbar.dataset.selectionMode = "";
      table.dataset.selectionActive = "";
      if (actions) actions.hidden = false;
      checks[0]?.focus({ preventScroll: true });
      update();
    };
    const clearSelection = () => {
      checks.forEach(check => { if (check) check.checked = false; });
      lastCheckedIndex = -1;
      update();
    };
    const exit = () => {
      clearSelection();
      delete toolbar.dataset.selectionMode;
      delete table.dataset.selectionActive;
      if (actions) actions.hidden = true;
      start?.focus({ preventScroll: true });
    };
    const onStart = () => enter();
    const onClear = () => clearSelection();
    const onCancel = () => exit();
    const onSelectAll = () => {
      checks.forEach(check => { if (check) check.checked = Boolean(selectAll?.checked); });
      update();
    };
    const onCopy = async () => {
      const paths = selectedRows().map(row => row.dataset.filePath || "").filter(Boolean);
      if (!paths.length || !copy) return;
      window.clearTimeout(copyFeedbackTimer);
      if (copyLabel) copyLabel.textContent = copyDefaultLabel;
      copy.disabled = true;
      copy.setAttribute("aria-busy", "true");
      try {
        await copyTextToClipboard(paths.join("\n"));
        if (status) status.textContent = toolbar.dataset.copySuccess || "";
        if (copyLabel) copyLabel.textContent = toolbar.dataset.copySuccess || copyDefaultLabel;
      } catch {
        if (status) status.textContent = toolbar.dataset.copyFailed || "";
        if (copyLabel) copyLabel.textContent = toolbar.dataset.copyFailed || copyDefaultLabel;
      } finally {
        copy.removeAttribute("aria-busy");
        update();
        copyFeedbackTimer = window.setTimeout(() => {
          if (copyLabel) copyLabel.textContent = copyDefaultLabel;
          if (status) status.textContent = "";
        }, 1600);
      }
    };
    const replaceSelectedPaths = form => {
      if (!form) return [];
      form.querySelectorAll('input[name="path"]').forEach(input => input.remove());
      const paths = selectedRows().map(row => row.dataset.filePath || "").filter(Boolean);
      paths.forEach(path => {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = "path";
        input.value = path;
        form.append(input);
      });
      return paths;
    };
    const onDownload = () => {
      if (!downloadForm || replaceSelectedPaths(downloadForm).length === 0) return;
      downloadForm.requestSubmit();
    };
    const closeMoveDialog = () => {
      if (moveDialog?.open) moveDialog.close();
      move?.focus({ preventScroll: true });
    };
    const onMove = () => {
      if (!moveDialog || !moveForm || replaceSelectedPaths(moveForm).length === 0) return;
      moveDialog.showModal();
      moveDialog.querySelector("[data-directory-tree] button")?.focus({ preventScroll: true });
    };
    const onMoveCancel = event => {
      event?.preventDefault();
      closeMoveDialog();
    };
    const onTrash = () => {
      const paths = replaceSelectedPaths(trashForm);
      if (!trashForm || !trashSubmit || paths.length === 0) return;
      trashForm.dataset.confirm = (toolbar.dataset.trashConfirm || "").replace("%d", String(paths.length));
      trashForm.requestSubmit(trashSubmit);
    };
    const onKeydown = event => {
      if (event.key === "Escape" && moveDialog?.open) return;
      if (event.key === "Escape" && toolbar.hasAttribute("data-selection-mode")) {
        event.preventDefault();
        exit();
      }
    };

    start.hidden = false;
    start.addEventListener("click", onStart);
    clear?.addEventListener("click", onClear);
    cancel?.addEventListener("click", onCancel);
    copy?.addEventListener("click", onCopy);
    download?.addEventListener("click", onDownload);
    move?.addEventListener("click", onMove);
    trash?.addEventListener("click", onTrash);
    moveClose.forEach(control => control.addEventListener("click", onMoveCancel));
    moveDialog?.addEventListener("cancel", onMoveCancel);
    selectAll?.addEventListener("change", onSelectAll);
    checks.forEach((check, index) => check?.addEventListener("click", event => {
      if (event.shiftKey && lastCheckedIndex >= 0) {
        const [from, to] = [lastCheckedIndex, index].sort((left, right) => left - right);
        for (let current = from; current <= to; current += 1) {
          if (checks[current]) checks[current].checked = check.checked;
        }
      }
      lastCheckedIndex = index;
      update();
    }));
    rows.forEach((row, index) => row.addEventListener("click", event => {
      if (!toolbar.hasAttribute("data-selection-mode") || event.target.closest("a,button,input,details,summary,form")) return;
      if (checks[index]) checks[index].checked = !checks[index].checked;
      lastCheckedIndex = index;
      update();
    }));
    document.addEventListener("keydown", onKeydown);
    cleanups.push(() => {
      start.removeEventListener("click", onStart);
      clear?.removeEventListener("click", onClear);
      cancel?.removeEventListener("click", onCancel);
      copy?.removeEventListener("click", onCopy);
      download?.removeEventListener("click", onDownload);
      move?.removeEventListener("click", onMove);
      trash?.removeEventListener("click", onTrash);
      moveClose.forEach(control => control.removeEventListener("click", onMoveCancel));
      moveDialog?.removeEventListener("cancel", onMoveCancel);
      if (moveDialog?.open) moveDialog.close();
      selectAll?.removeEventListener("change", onSelectAll);
      document.removeEventListener("keydown", onKeydown);
      window.clearTimeout(copyFeedbackTimer);
    });
  }

  function initFileQuickAccess(root = document, cleanups = []) {
    const disclosure = root.querySelector("[data-file-quick-access],[data-file-pin-controller]");
    if (!disclosure) return;
    const pinControls = Array.from(root.querySelectorAll("[data-file-pin]"));
    const list = disclosure.querySelector("[data-file-quick-list]");
    const empty = disclosure.querySelector("[data-file-quick-empty]");
    const count = disclosure.querySelector("[data-file-quick-count]");
    const countLabel = disclosure.querySelector("[data-file-quick-count-label]");
    const oneLabel = disclosure.querySelector("[data-file-quick-one-label]");
    const manyLabel = disclosure.querySelector("[data-file-quick-many-label]");
	const status = disclosure.querySelector("[data-file-quick-status]");
    const hasPresentation = Boolean(list && empty && count && countLabel && oneLabel && manyLabel && status);
    if (!hasPresentation && pinControls.length === 0) return;
    if (hasPresentation && disclosure.tagName === "DETAILS") disclosure.open = disclosure.dataset.initiallyOpen === "true";
    const drawerHost = root.querySelector("[data-file-quick-edit-drawer]");
    const drawer = drawerHost?.querySelector(".file-quick-edit-drawer");
    const editForm = drawerHost?.querySelector("[data-file-quick-edit-form]");
    const editPath = drawerHost?.querySelector("[data-file-quick-edit-path]");
    const editLabel = drawerHost?.querySelector("[data-file-quick-edit-label]");
    const editNote = drawerHost?.querySelector("[data-file-quick-edit-note]");
    const editGroup = drawerHost?.querySelector("[data-file-quick-edit-group]");
    const editTechnical = drawerHost?.querySelector("[data-file-quick-edit-technical]");
    // Keep the fixed drawer in the viewport layer because animated workspace
    // ancestors establish their own containing blocks for fixed descendants.
    const drawerOriginParent = drawerHost?.parentElement;
    const drawerOriginNextSibling = drawerHost?.nextSibling;
    const promotedDrawer = Boolean(drawerHost && drawerHost.parentElement !== document.body);
    if (promotedDrawer) document.body.append(drawerHost);
	const validationController = new AbortController();
	const validationCache = new Map();
	cleanups.push(() => validationController.abort());

    const storageKey = "scriptboard.files.pinnedDirectories.v2";
    const isValidPin = pin => {
      if (!pin || typeof pin.path !== "string" || pin.path.length === 0 ||
        typeof pin.label !== "string" || pin.label.length === 0 ||
		 typeof pin.href !== "string" || !pin.href.startsWith("/") || !["directory", "file"].includes(pin.kind) ||
		 (pin.groupId != null && typeof pin.groupId !== "string")) return false;
      try {
        const target = new URL(pin.href, location.origin);
        const targetPath = pin.kind === "file" ? target.searchParams.get("focus_path") : target.searchParams.get("path");
        return target.origin === location.origin && target.pathname === "/resources/files" && targetPath === pin.path;
      } catch {
        return false;
      }
    };
	const normalizePins = value => {
	  if (!Array.isArray(value)) return [];
	  const paths = new Set();
	  return value.map(pin => pin && typeof pin === "object" && !pin.kind ? { ...pin, kind: "directory" } : pin).filter(isValidPin).filter(pin => {
		if (paths.has(pin.path)) return false;
		paths.add(pin.path);
		return true;
	  }).slice(0, 30);
	};
	let legacyPins = [];
	try { legacyPins = normalizePins(JSON.parse(localStorage.getItem(storageKey) || "[]")); } catch { /* ignore invalid legacy storage */ }
	let pins = [];
	let groups = [];
	const normalizeGroups = value => Array.isArray(value) ? value.filter(group => group && typeof group.ID === "string" && typeof group.Name === "string") : [];
	const validatePin = pin => {
	  let validation = validationCache.get(pin.path);
	  if (validation) return validation;
	  const validationURL = new URL(disclosure.dataset.validationUrl || "/resources/files/validate", location.origin);
	  validationURL.searchParams.set("path", pin.path);
	  validation = fetch(validationURL, { headers: { Accept: "application/json" }, signal: validationController.signal })
		.then(response => response.ok ? response.json() : { accessible: false })
		.then(result => Boolean(result?.accessible))
		.catch(error => {
		  if (error?.name === "AbortError") return false;
		  validationCache.delete(pin.path);
		  return false;
		});
	  validationCache.set(pin.path, validation);
	  return validation;
	};
	const showSaveError = () => {
	  if (!status) return;
	  status.textContent = disclosure.dataset.saveFailed;
	  status.hidden = false;
	};
	const clearSaveError = () => {
	  if (!status) return;
	  status.textContent = "";
	  status.hidden = true;
	};
	const savePin = async (action, values = {}) => {
	  const response = await fetch(disclosure.dataset.pinsUrl, {
		method: "POST",
		credentials: "same-origin",
		headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
		body: new URLSearchParams({ csrf_token: disclosure.dataset.csrfToken, action, ...values }),
		signal: validationController.signal,
	  });
	  if (!response.ok) throw new Error(`Unable to save Quick access (${response.status})`);
	  const payload = await response.json();
	  pins = normalizePins(payload?.pins);
	  groups = normalizeGroups(payload?.groups);
	  clearSaveError();
    };
    const renderControl = control => {
      const pinned = pins.some(pin => pin.path === control.dataset.filePinPath);
      const label = pinned ? control.dataset.unpinLabel : control.dataset.pinLabel;
      control.hidden = false;
      control.setAttribute("aria-pressed", String(pinned));
      control.setAttribute("aria-label", label);
      control.dataset.tooltip = label;
      setControlIcon(control.querySelector("span"), pinned ? "pin-off" : "pin");
    };
    const closeEditor = () => {
      if (!drawerHost) return;
      drawerHost.classList.remove("is-open");
      drawerHost.setAttribute("aria-hidden", "true");
      document.body.classList.remove("has-file-quick-edit-drawer");
    };
    if (drawerHost) cleanups.push(() => {
      closeEditor();
      // Return the drawer before PJAX cleanup so deferred file data can
      // initialize it again while full page swaps discard it with the old page.
      if (promotedDrawer && drawerOriginParent?.isConnected) {
        const anchor = drawerOriginNextSibling?.parentElement === drawerOriginParent ? drawerOriginNextSibling : null;
        drawerOriginParent.insertBefore(drawerHost, anchor);
      } else if (promotedDrawer) {
        drawerHost.remove();
      }
    });
    const openEditor = pin => {
      if (!drawerHost || !drawer || !editPath || !editLabel || !editTechnical) return;
      editPath.value = pin.path;
      editLabel.value = pin.label;
      if (editNote) editNote.value = pin.note || "";
      if (editGroup) {
		editGroup.replaceChildren(new Option(disclosure.dataset.ungroupedLabel || "Ungrouped", ""));
		groups.forEach(group => editGroup.add(new Option(group.Name, group.ID)));
		editGroup.value = pin.groupId || "";
	  }
      editTechnical.textContent = pin.path;
      drawerHost.classList.add("is-open");
      drawerHost.setAttribute("aria-hidden", "false");
      document.body.classList.add("has-file-quick-edit-drawer");
      requestAnimationFrame(() => { drawer.focus(); editLabel.focus(); editLabel.select(); });
    };
    drawerHost?.querySelectorAll("[data-file-quick-edit-close]").forEach(control => control.addEventListener("click", closeEditor));
    drawerHost?.addEventListener("keydown", event => { if (event.key === "Escape") closeEditor(); });
    editForm?.addEventListener("submit", async event => {
      event.preventDefault();
      const submit = editForm.querySelector('[type="submit"]');
      if (submit) submit.disabled = true;
      try {
		await savePin("rename", { path: editPath.value, label: editLabel.value, note: editNote?.value || "", group_id: editGroup?.value || "" });
        closeEditor();
        render();
      } catch (error) {
        if (error?.name !== "AbortError") showSaveError();
      } finally {
        if (submit) submit.disabled = false;
      }
    });
    let draggedPath = "";
    const saveOrder = async () => {
      await savePin("reorder", { order: JSON.stringify(pins.map(pin => pin.path)) });
      render();
    };
    const movePin = async (path, offset) => {
      const index = pins.findIndex(pin => pin.path === path);
	  if (index < 0) return;
	  const groupPins = pins.filter(pin => (pin.groupId || "") === (pins[index].groupId || ""));
	  const groupIndex = groupPins.findIndex(pin => pin.path === path);
	  const neighbor = groupPins[groupIndex + offset];
	  if (!neighbor) return;
	  const destination = pins.findIndex(pin => pin.path === neighbor.path);
      [pins[index], pins[destination]] = [pins[destination], pins[index]];
      render();
      try { await saveOrder(); } catch (error) { if (error?.name !== "AbortError") showSaveError(); }
    };
    const render = () => {
      if (hasPresentation) {
      count.textContent = String(pins.length);
      countLabel.textContent = pins.length === 1 ? oneLabel.textContent : manyLabel.textContent;
      empty.hidden = pins.length > 0 || groups.length > 0;
      list.hidden = pins.length === 0 && groups.length === 0;
      list.replaceChildren();
	  const sections = groups.map(group => ({ id: group.ID, name: group.Name }));
	  if (pins.some(pin => !pin.groupId)) sections.push({ id: "", name: disclosure.dataset.ungroupedLabel || "Ungrouped" });
	  const collapseKey = "scriptboard.file-quick-access-groups.collapsed";
	  let collapsed = new Set();
	  try { collapsed = new Set(JSON.parse(localStorage.getItem(collapseKey) || "[]")); } catch { collapsed = new Set(); }
	  sections.forEach(section => {
		const group = document.createElement("li");
        group.className = "quick-access-group";
        const groupList = document.createElement("ul");
        groupList.id = "quick-access-group-" + (section.id || "ungrouped");
        groupList.className = "quick-access-group__items";
        groupList.hidden = collapsed.has(section.id || "ungrouped");
        const heading = document.createElement("div");
		heading.className = "file-quick-group-title";
		const toggle = document.createElement("button");
		toggle.type = "button";
		toggle.className = "file-quick-group-title__toggle";
        toggle.setAttribute("aria-expanded", String(!groupList.hidden));
        toggle.setAttribute("aria-controls", groupList.id);
		toggle.append(makeIcon(collapsed.has(section.id || "ungrouped") ? "chevron-right" : "chevron-down"), makeIcon(section.id ? "folder" : "folder-open"));
		const title = document.createElement("strong");
		title.textContent = section.name;
		const badge = document.createElement("small");
		badge.textContent = String(pins.filter(pin => (pin.groupId || "") === section.id).length);
		toggle.append(title, badge);
		toggle.addEventListener("click", () => {
		  const key = section.id || "ungrouped";
		  if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
		  try { localStorage.setItem(collapseKey, JSON.stringify([...collapsed])); } catch { /* local preference only */ }
		  render();
          document.getElementById(groupList.id)?.previousElementSibling?.querySelector("button")?.focus();
		});
        const groupTitle = document.createElement("h2");
        groupTitle.append(toggle);
        heading.append(groupTitle);
		if (section.id && disclosure.dataset.manageGroups === "true") {
		  const moveGroupForm = document.createElement("form");
		  moveGroupForm.method = "post";
		  moveGroupForm.action = `/config/groups/${encodeURIComponent(section.id)}/move?return_to=%2Fconfig%2Fquick-access`;
		  moveGroupForm.dataset.async = "";
		  const csrf = document.createElement("input");
		  csrf.type = "hidden"; csrf.name = "csrf_token"; csrf.value = disclosure.dataset.csrfToken || "";
		  const up = document.createElement("button");
		  up.setAttribute("aria-label", disclosure.dataset.moveUpLabel || "Move up");
		  up.type = "submit"; up.name = "direction"; up.value = "up"; up.className = "icon-button"; up.append(makeIcon("arrow-up"));
		  const down = document.createElement("button");
		  down.setAttribute("aria-label", disclosure.dataset.moveDownLabel || "Move down");
		  down.type = "submit"; down.name = "direction"; down.value = "down"; down.className = "icon-button"; down.append(makeIcon("arrow-down"));
		  moveGroupForm.append(csrf, up, down);
		  const editGroupLink = document.createElement("a");
		  editGroupLink.className = "icon-button";
		  editGroupLink.href = `/config/groups/${encodeURIComponent(section.id)}/edit?return_to=%2Fconfig%2Fquick-access`;
		  editGroupLink.dataset.taskLink = "";
          editGroupLink.setAttribute("aria-label", `${disclosure.dataset.editGroupLabel || "Edit"}: ${section.name}`);
		  editGroupLink.append(makeIcon("square-pen"));
		  const deleteGroupLink = document.createElement("a");
		  deleteGroupLink.className = "icon-button";
		  deleteGroupLink.href = `/config/groups/${encodeURIComponent(section.id)}/delete?return_to=%2Fconfig%2Fquick-access`;
		  deleteGroupLink.dataset.taskLink = "";
          deleteGroupLink.setAttribute("aria-label", `${disclosure.dataset.deleteGroupLabel || "Delete"}: ${section.name}`);
		  deleteGroupLink.append(makeIcon("trash-2"));
		  heading.append(moveGroupForm, editGroupLink, deleteGroupLink);
		}
        group.append(heading, groupList);
        list.append(group);
        if (!pins.some(pin => (pin.groupId || "") === section.id)) {
          const emptyGroup = document.createElement("li");
          emptyGroup.className = "empty-copy";
          emptyGroup.textContent = disclosure.dataset.emptyGroupLabel || "No items in this group.";
          groupList.append(emptyGroup);
        }
		if (collapsed.has(section.id || "ungrouped")) return;
		pins.filter(pin => (pin.groupId || "") === section.id).forEach(pin => {
        const item = document.createElement("li");
        item.className = "file-quick-row";
        item.draggable = true;
        item.dataset.fileQuickPath = pin.path;

        const grip = document.createElement("button");
        grip.className = "file-quick-row__grip icon-button";
        grip.type = "button";
        grip.setAttribute("aria-label", pin.label);
        grip.append(makeIcon("grip-vertical"));
        grip.addEventListener("keydown", event => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          movePin(pin.path, event.key === "ArrowUp" ? -1 : 1);
        });
        item.addEventListener("dragstart", event => {
          draggedPath = pin.path;
          item.classList.add("is-dragging");
          event.dataTransfer?.setData("text/plain", pin.path);
        });
        item.addEventListener("dragover", event => event.preventDefault());
		item.addEventListener("drop", async event => {
		  event.preventDefault();
		  const source = pins.findIndex(candidate => candidate.path === draggedPath);
		  const destination = pins.findIndex(candidate => candidate.path === pin.path);
		  if (source < 0 || destination < 0 || source === destination || (pins[source].groupId || "") !== (pin.groupId || "")) return;
          const [moved] = pins.splice(source, 1);
          pins.splice(destination, 0, moved);
          render();
          try { await saveOrder(); } catch (error) { if (error?.name !== "AbortError") showSaveError(); }
        });
        item.addEventListener("dragend", () => { draggedPath = ""; item.classList.remove("is-dragging"); });

        const link = document.createElement("a");
		link.setAttribute("aria-disabled", "true");
        const icon = document.createElement("span");
        icon.className = "file-quick-row__icon";
        icon.append(makeIcon(pin.kind === "file" ? "file" : "folder"));
        const copy = document.createElement("span");
        const label = document.createElement("strong");
        label.textContent = pin.label;
        const path = document.createElement("small");
        path.textContent = pin.path;
        path.title = pin.path;
        copy.append(label, path);
		link.append(icon, copy);
		// Keep the real destination on the anchor while validation is pending so
		// modified and middle clicks retain the browser's native navigation intent.
		link.setAttribute("href", pin.href);
		const validation = validatePin(pin);
		validation.then(accessible => {
		  if (!link.isConnected || !pins.some(candidate => candidate.path === pin.path)) return;
		  if (accessible) {
			link.removeAttribute("aria-disabled");
			return;
		  }
		  link.removeAttribute("href");
		  link.dataset.unavailable = "true";
		});
		let openWhenValidated = false;
		link.addEventListener("click", event => {
		  if (!link.hasAttribute("aria-disabled")) {
			disclosure.open = false;
			return;
		  }
		  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		  event.preventDefault();
		  if (openWhenValidated) return;
		  openWhenValidated = true;
		  validation.then(accessible => {
			openWhenValidated = false;
			if (accessible && link.isConnected) {
			  disclosure.open = false;
			  location.assign(pin.href);
			}
		  });
		});

        const remove = document.createElement("button");
        remove.className = "icon-button";
        remove.type = "button";
        remove.setAttribute("aria-label", `${disclosure.dataset.removeLabel}: ${pin.label}`);
        remove.dataset.tooltip = disclosure.dataset.removeLabel;
        remove.append(makeIcon("pin-off"));
		remove.addEventListener("click", async () => {
		  remove.disabled = true;
		  try {
			await savePin("unpin", { path: pin.path });
			render();
		  } catch (error) {
			if (error?.name !== "AbortError") showSaveError();
		  } finally {
			remove.disabled = false;
		  }
        });
        const edit = document.createElement("button");
        edit.className = "icon-button";
        edit.type = "button";
        edit.setAttribute("aria-label", `${disclosure.dataset.editLabel}: ${pin.label}`);
        edit.dataset.fileQuickEdit = "";
        edit.dataset.tooltip = disclosure.dataset.editLabel;
        edit.append(makeIcon("pencil"));
        edit.addEventListener("click", () => openEditor(pin));
        item.append(grip, link, edit, remove);
		groupList.append(item);
		});
      });
      }
      pinControls.forEach(renderControl);
    };

    pinControls.forEach(control => {
	  const onToggle = async () => {
        const path = control.dataset.filePinPath;
		if (!path) return;
		control.disabled = true;
		try {
		  await savePin(pins.some(candidate => candidate.path === path) ? "unpin" : "pin", { path });
		  render();
		} catch (error) {
		  if (error?.name !== "AbortError") showSaveError();
		} finally {
		  control.disabled = false;
		}
      };
      control.addEventListener("click", onToggle);
      cleanups.push(() => control.removeEventListener("click", onToggle));
    });

	const loadPins = async () => {
	  try {
		const response = await fetch(disclosure.dataset.pinsUrl, {
		  credentials: "same-origin", headers: { Accept: "application/json" }, signal: validationController.signal,
		});
		if (!response.ok) throw new Error(`Unable to read Quick access (${response.status})`);
		const payload = await response.json();
		pins = normalizePins(payload?.pins);
		groups = normalizeGroups(payload?.groups);
		let migrated = true;
		for (const pin of legacyPins) {
		  if (pins.some(candidate => candidate.path === pin.path)) continue;
		  try { await savePin("pin", { path: pin.path }); } catch (error) {
			if (error?.name === "AbortError") return;
			migrated = false;
		  }
		}
		if (migrated) {
		  try { localStorage.removeItem(storageKey); } catch { /* migration is already durable on the server */ }
		} else {
		  showSaveError();
		}
	  } catch (error) {
		if (error?.name === "AbortError") return;
		pins = legacyPins;
		showSaveError();
	  }
	  if (hasPresentation) disclosure.hidden = false;
	  render();
	};
	loadPins();
    const focusedRow = root.querySelector("[data-file-focus]");
    if (focusedRow) requestAnimationFrame(() => { focusedRow.focus({ preventScroll: true }); focusedRow.scrollIntoView({ block: "center" }); });
  }

  function initFileOperation(cleanups) {
    const root = document.querySelector("[data-file-operation]");
    if (!root || !root.dataset.eventsUrl) return;
    const phase = root.querySelector("[data-file-operation-phase]");
    const state = root.querySelector("[data-file-operation-state]");
    const error = root.querySelector("[data-file-operation-error]");
    const progress = root.querySelector("[data-file-operation-progress]");
    const bytes = root.querySelector("[data-file-operation-bytes]");
    const formatBytes = value => {
      let amount = Number(value) || 0;
      const units = ["B", "KiB", "MiB", "GiB", "TiB"];
      let unit = 0;
      while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1; }
      return `${unit === 0 ? Math.round(amount) : amount.toFixed(1)} ${units[unit]}`;
    };
    const terminal = new Set(["completed", "rolled_back", "cancelled", "failed"]);
    const stream = new EventSource(root.dataset.eventsUrl);
    stream.addEventListener("progress", event => {
      let operation;
      try { operation = JSON.parse(event.data); } catch { return; }
      if (phase) phase.textContent = operation.phase || "";
      if (state) state.textContent = operation.phase || "";
      if (error) error.textContent = operation.error || "";
      if (progress) {
        progress.max = Math.max(1, Number(operation.bytesTotal) || 0);
        progress.value = Math.max(0, Number(operation.bytesCompleted) || 0);
      }
      if (bytes) bytes.textContent = `${formatBytes(operation.bytesCompleted)} / ${formatBytes(operation.bytesTotal)}`;
      if (terminal.has(operation.phase)) stream.close();
    });
    cleanups.push(() => stream.close());
  }

  function initGroupedRecords(cleanups) {
    document.querySelectorAll("[data-grouped-records]").forEach(page => {
      const namespace = page.dataset.groupedRecords;
      if (!namespace) return;
      const storageKey = `scriptboard.${namespace}.collapsed`;
      let collapsed = new Set();
      try {
        const stored = JSON.parse(localStorage.getItem(storageKey) || "[]");
        if (Array.isArray(stored)) collapsed = new Set(stored.filter(value => typeof value === "string"));
      } catch {
        collapsed = new Set();
      }

      const persist = () => {
        try {
          localStorage.setItem(storageKey, JSON.stringify([...collapsed]));
        } catch {
          // Storage may be unavailable in hardened or private browser sessions.
        }
      };

      page.querySelectorAll("[data-record-group]").forEach(group => {
        const id = group.dataset.recordGroup;
        const toggle = group.querySelector("[data-group-toggle]");
        const body = group.querySelector("[data-group-body]");
        if (!id || !toggle || !body) return;

        const render = isCollapsed => {
          group.classList.toggle("is-collapsed", isCollapsed);
          toggle.setAttribute("aria-expanded", String(!isCollapsed));
          body.hidden = isCollapsed;
        };
        render(collapsed.has(id));

        const onToggle = () => {
          if (collapsed.has(id)) collapsed.delete(id);
          else collapsed.add(id);
          render(collapsed.has(id));
          persist();
        };
        toggle.addEventListener("click", onToggle);
        cleanups.push(() => toggle.removeEventListener("click", onToggle));
      });
    });
  }

  function initQuickRunReordering(root) {
    if (!root?.dataset.quickRunReorderUrl) return () => {};
    const status = root.querySelector("[data-quick-run-reorder-status]");
    const guidance = root.querySelector("[data-quick-run-reorder-guidance]");
    const toggle = root.querySelector("[data-quick-run-reorder-toggle]");
    const finish = root.querySelector("[data-quick-run-reorder-finish]");
    const cancel = root.querySelector("[data-quick-run-reorder-cancel]");
    let initialItems = new Map([...root.querySelectorAll("[data-quick-run-group]")].map(group => [group.dataset.quickRunGroup, [...group.querySelectorAll("[data-quick-run-id]")].map(item => item.dataset.quickRunId)]));
    const initiallyCollapsed = new Set([...root.querySelectorAll("[data-quick-run-group].is-collapsed")].map(group => group.dataset.quickRunGroup));
    let dragged;
    let busy = false;
    let active = root.dataset.quickRunReorderActive === "true";
    const setBusy = value => {
      busy = value;
      if (finish) finish.disabled = value;
      if (cancel) cancel.disabled = value;
      root.toggleAttribute("aria-busy", value);
    };
    const restoreOrder = () => {
      for (const [groupID, ids] of initialItems) {
        const grid = [...root.querySelectorAll("[data-quick-run-group]")].find(group => group.dataset.quickRunGroup === groupID)?.querySelector(".qr-grid");
        for (const id of ids) {
          const item = [...(grid?.querySelectorAll("[data-quick-run-id]") || [])].find(candidate => candidate.dataset.quickRunId === id);
          if (item) grid.append(item);
        }
      }
    };
    const setActive = value => {
      active = value;
      root.dataset.quickRunReorderActive = String(value);
      guidance?.toggleAttribute("hidden", !value);
      toggle?.setAttribute("aria-expanded", String(value));
      root.querySelectorAll("[data-quick-run-id]").forEach(item => {
        item.toggleAttribute("data-quick-run-drag-handle", value);
        if (value) {
          item.setAttribute("draggable", "true");
          item.setAttribute("tabindex", "0");
          item.setAttribute("aria-label", item.dataset.quickRunDragLabel || "");
        } else {
          item.removeAttribute("draggable");
          item.removeAttribute("tabindex");
          item.removeAttribute("aria-label");
        }
      });
      root.querySelectorAll("[data-quick-run-group]").forEach(group => {
        const groupToggle = group.querySelector("[data-group-toggle]");
        const body = group.querySelector("[data-group-body]");
        if (groupToggle) groupToggle.disabled = value;
        if (value) {
          group.classList.remove("is-collapsed");
          groupToggle?.setAttribute("aria-expanded", "true");
          if (body) body.hidden = false;
        } else if (initiallyCollapsed.has(group.dataset.quickRunGroup)) {
          group.classList.add("is-collapsed");
          groupToggle?.setAttribute("aria-expanded", "false");
          if (body) body.hidden = true;
        }
      });
      const url = new URL(window.location.href);
      if (value) url.searchParams.set("reorder", "1");
      else url.searchParams.delete("reorder");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    };
    const save = async () => {
      if (busy) return;
      setBusy(true);
      if (status) status.textContent = root.dataset.reorderSaving || "Saving order…";
      const body = new URLSearchParams({ csrf_token: root.dataset.csrfToken || "" });
      // 分组内排序仍提交完整真实分组清单，满足并发变更校验且不改动分组顺序。
      root.querySelectorAll('[data-quick-run-group]:not([data-quick-run-group="ungrouped"])').forEach(group => body.append("group_id", group.dataset.quickRunGroup));
      root.querySelectorAll("[data-quick-run-id]").forEach(item => body.append("quick_run_id", item.dataset.quickRunId));
      try {
        const response = await fetch(root.dataset.quickRunReorderUrl, { method: "POST", body, headers: { Accept: "text/plain" } });
        if (!response.ok) throw new Error(await response.text());
        if (status) status.textContent = root.dataset.reorderSaved || "Order saved";
        initialItems = new Map([...root.querySelectorAll("[data-quick-run-group]")].map(group => [group.dataset.quickRunGroup, [...group.querySelectorAll("[data-quick-run-id]")].map(item => item.dataset.quickRunId)]));
        setBusy(false);
        setActive(false);
      } catch (_) {
        restoreOrder();
        if (status) status.textContent = root.dataset.reorderFailed || "Order was not saved. The original order was restored.";
        setBusy(false);
      }
    };
    const onKeyDown = event => {
      if (!active || busy || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      const itemHandle = event.target.closest("[data-quick-run-drag-handle]");
      const direction = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1;
      const node = itemHandle?.closest("[data-quick-run-id]");
      const peers = [...(node?.parentElement.querySelectorAll(":scope > [data-quick-run-id]") || [])];
      const target = peers[peers.indexOf(node) + direction];
      if (!node || !target) return;
      event.preventDefault();
      target.parentElement.insertBefore(node, direction < 0 ? target : target.nextSibling);
      itemHandle.focus();
      if (status) status.textContent = "";
    };
    const onDragStart = event => {
      if (!active || busy) return;
      const itemHandle = event.target.closest("[data-quick-run-drag-handle]");
      const node = itemHandle?.closest("[data-quick-run-id]");
      if (!node) return;
      dragged = { node };
      node.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", node.dataset.quickRunId);
    };
    const onDragOver = event => {
      if (!dragged) return;
      const target = event.target.closest("[data-quick-run-drag-handle]");
      if (!target || target === dragged.node || target.parentElement !== dragged.node.parentElement) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const targetRect = target.getBoundingClientRect();
      const columns = getComputedStyle(target.parentElement).gridTemplateColumns.split(" ").length;
      const before = columns > 1
        ? event.clientX < targetRect.left + targetRect.width / 2
        : event.clientY < targetRect.top + targetRect.height / 2;
      target.parentElement.insertBefore(dragged.node, before ? target : target.nextSibling);
    };
    const onDrop = event => { if (dragged) { event.preventDefault(); if (status) status.textContent = ""; } };
    const onDragEnd = () => { dragged?.node.classList.remove("is-dragging"); dragged = undefined; };
    const onToggle = event => {
      event.preventDefault();
      if (busy || active) return;
      if (status) status.textContent = "";
      setActive(true);
      guidance?.querySelector("button")?.focus();
    };
    const onCancel = () => {
      if (busy) return;
      restoreOrder();
      if (status) status.textContent = "";
      setActive(false);
      toggle?.focus();
    };
    setActive(active);
    root.addEventListener("keydown", onKeyDown);
    root.addEventListener("dragstart", onDragStart);
    root.addEventListener("dragover", onDragOver);
    root.addEventListener("drop", onDrop);
    root.addEventListener("dragend", onDragEnd);
    toggle?.addEventListener("click", onToggle);
    finish?.addEventListener("click", save);
    cancel?.addEventListener("click", onCancel);
    return () => {
      root.removeEventListener("keydown", onKeyDown);
      root.removeEventListener("dragstart", onDragStart);
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("drop", onDrop);
      root.removeEventListener("dragend", onDragEnd);
      toggle?.removeEventListener("click", onToggle);
      finish?.removeEventListener("click", save);
      cancel?.removeEventListener("click", onCancel);
    };
  }

  // 文档管理页复用快捷执行的排序模式，拖动目标改为分组表格中的行。
  function initDocumentReordering(root) {
    if (!root?.dataset.documentReorderUrl) return () => {};
    const status = root.querySelector("[data-document-reorder-status]");
    const guidance = root.querySelector("[data-document-reorder-guidance]");
    const toggle = root.querySelector("[data-document-reorder-toggle]");
    const finish = root.querySelector("[data-document-reorder-finish]");
    const cancel = root.querySelector("[data-document-reorder-cancel]");
    let initialItems = new Map([...root.querySelectorAll("[data-document-group]")].map(group => [group.dataset.documentGroup, [...group.querySelectorAll("[data-document-id]")].map(row => row.dataset.documentId)]));
    const initiallyCollapsed = new Set([...root.querySelectorAll("[data-document-group].is-collapsed")].map(group => group.dataset.documentGroup));
    let dragged;
    let busy = false;
    let active = root.dataset.documentReorderActive === "true";
    const setBusy = value => {
      busy = value;
      if (finish) finish.disabled = value;
      if (cancel) cancel.disabled = value;
      root.toggleAttribute("aria-busy", value);
    };
    const restoreOrder = () => {
      for (const [groupID, ids] of initialItems) {
        const body = [...root.querySelectorAll("[data-document-group]")].find(group => group.dataset.documentGroup === groupID)?.querySelector("tbody");
        for (const id of ids) {
          const row = [...(body?.querySelectorAll("[data-document-id]") || [])].find(candidate => candidate.dataset.documentId === id);
          if (row) body.append(row);
        }
      }
    };
    const setActive = value => {
      active = value;
      root.dataset.documentReorderActive = String(value);
      guidance?.toggleAttribute("hidden", !value);
      toggle?.setAttribute("aria-expanded", String(value));
      root.querySelectorAll("[data-document-id]").forEach(row => {
        row.toggleAttribute("data-document-drag-handle", value);
        if (value) {
          row.setAttribute("draggable", "true");
          row.setAttribute("tabindex", "0");
          row.setAttribute("aria-label", row.dataset.documentDragLabel || "");
        } else {
          row.removeAttribute("draggable");
          row.removeAttribute("tabindex");
          row.removeAttribute("aria-label");
        }
      });
      root.querySelectorAll("[data-document-group]").forEach(group => {
        const groupToggle = group.querySelector("[data-group-toggle]");
        const body = group.querySelector("[data-group-body]");
        if (groupToggle) groupToggle.disabled = value;
        if (value) {
          group.classList.remove("is-collapsed");
          groupToggle?.setAttribute("aria-expanded", "true");
          if (body) body.hidden = false;
        } else if (initiallyCollapsed.has(group.dataset.documentGroup)) {
          group.classList.add("is-collapsed");
          groupToggle?.setAttribute("aria-expanded", "false");
          if (body) body.hidden = true;
        }
      });
      const url = new URL(window.location.href);
      if (value) url.searchParams.set("reorder", "1");
      else url.searchParams.delete("reorder");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    };
    const save = async () => {
      if (busy) return;
      setBusy(true);
      if (status) status.textContent = root.dataset.reorderSaving || "Saving order…";
      const body = new URLSearchParams({ csrf_token: root.dataset.csrfToken || "" });
      root.querySelectorAll("[data-document-id]").forEach(row => body.append("document_id", row.dataset.documentId));
      try {
        const response = await fetch(root.dataset.documentReorderUrl, { method: "POST", body, headers: { Accept: "text/plain" } });
        if (!response.ok) throw new Error(await response.text());
        if (status) status.textContent = root.dataset.reorderSaved || "Order saved";
        initialItems = new Map([...root.querySelectorAll("[data-document-group]")].map(group => [group.dataset.documentGroup, [...group.querySelectorAll("[data-document-id]")].map(row => row.dataset.documentId)]));
        setBusy(false);
        setActive(false);
      } catch (_) {
        restoreOrder();
        if (status) status.textContent = root.dataset.reorderFailed || "Order was not saved. The original order was restored.";
        setBusy(false);
      }
    };
    const onKeyDown = event => {
      if (!active || busy || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      const rowHandle = event.target.closest("[data-document-drag-handle]");
      const direction = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1;
      const node = rowHandle?.closest("[data-document-id]");
      const peers = [...(node?.parentElement.querySelectorAll(":scope > [data-document-id]") || [])];
      const target = peers[peers.indexOf(node) + direction];
      if (!node || !target) return;
      event.preventDefault();
      target.parentElement.insertBefore(node, direction < 0 ? target : target.nextSibling);
      rowHandle.focus();
      if (status) status.textContent = "";
    };
    const onDragStart = event => {
      if (!active || busy) return;
      const rowHandle = event.target.closest("[data-document-drag-handle]");
      const node = rowHandle?.closest("[data-document-id]");
      if (!node) return;
      dragged = { node };
      node.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", node.dataset.documentId);
    };
    const onDragOver = event => {
      if (!dragged) return;
      const target = event.target.closest("[data-document-drag-handle]");
      if (!target || target === dragged.node || target.parentElement !== dragged.node.parentElement) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const targetRect = target.getBoundingClientRect();
      const before = event.clientY < targetRect.top + targetRect.height / 2;
      target.parentElement.insertBefore(dragged.node, before ? target : target.nextSibling);
    };
    const onDrop = event => { if (dragged) { event.preventDefault(); if (status) status.textContent = ""; } };
    const onDragEnd = () => { dragged?.node.classList.remove("is-dragging"); dragged = undefined; };
    const onToggle = event => {
      event.preventDefault();
      if (busy || active) return;
      if (status) status.textContent = "";
      setActive(true);
      guidance?.querySelector("button")?.focus();
    };
    const onCancel = () => {
      if (busy) return;
      restoreOrder();
      if (status) status.textContent = "";
      setActive(false);
      toggle?.focus();
    };
    setActive(active);
    root.addEventListener("keydown", onKeyDown);
    root.addEventListener("dragstart", onDragStart);
    root.addEventListener("dragover", onDragOver);
    root.addEventListener("drop", onDrop);
    root.addEventListener("dragend", onDragEnd);
    toggle?.addEventListener("click", onToggle);
    finish?.addEventListener("click", save);
    cancel?.addEventListener("click", onCancel);
    return () => {
      root.removeEventListener("keydown", onKeyDown);
      root.removeEventListener("dragstart", onDragStart);
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("drop", onDrop);
      root.removeEventListener("dragend", onDragEnd);
      toggle?.removeEventListener("click", onToggle);
      finish?.removeEventListener("click", save);
      cancel?.removeEventListener("click", onCancel);
    };
  }

  function initScheduleCron(cleanups, root = document) {
    const form = root.querySelector("[data-schedule-form]");
    if (!form) return;
    const input = form.querySelector("[data-cron-expression]");
    const feedback = form.querySelector("[data-cron-feedback]");
    const presets = Array.from(form.querySelectorAll("[data-cron-preset]"));
    const guided = form.querySelector("[data-cron-guided]");
    const modeButtons = Array.from(form.querySelectorAll("[data-cron-mode]"));
    const sentenceLead = form.querySelector("[data-cron-sentence-lead]");
    const intervalInput = form.querySelector("[data-cron-interval]");
    const unitSelect = form.querySelector("[data-cron-unit]");
    const monthDayInput = form.querySelector("[data-cron-month-day]");
    const timeInput = form.querySelector("[data-cron-guided-time-input]");
    const weekdays = form.querySelector("[data-cron-weekdays]");
    const currentExpression = form.querySelector("[data-cron-current]");
    const guidedStatus = form.querySelector("[data-cron-guided-status]");
    const customNote = form.querySelector("[data-cron-custom-note]");
    const parseButton = form.querySelector("[data-cron-parse]");
    if (!input || !feedback) return;

    let debounceTimer = 0;
    let requestController = null;
    let requestSequence = 0;
    let guidedMode = "";

    const node = (tag, className, text) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const normalizedInput = () => input.value.trim().replace(/\s+/g, " ").toUpperCase();
    const setGuidedStatus = (message, state = "") => {
      if (!guidedStatus) return;
      guidedStatus.textContent = message;
      guidedStatus.dataset.state = state;
    };
    const setCurrentExpression = expression => {
      if (currentExpression) currentExpression.textContent = expression || "—";
    };
    const syncPresets = () => {
      const value = normalizedInput();
      presets.forEach(button => {
        const active = value === button.dataset.cronPreset.toUpperCase();
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    };
    const setGuidedMode = mode => {
      guidedMode = mode;
      modeButtons.forEach(button => {
        const active = button.dataset.cronMode === mode;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
        if (active && sentenceLead) sentenceLead.textContent = button.textContent.trim();
      });
      form.querySelectorAll("[data-cron-field]").forEach(field => {
        const kind = field.dataset.cronField;
        const visible = (kind === "interval" || kind === "unit") ? mode === "interval" :
          kind === "month-day" ? mode === "monthly" :
            kind === "time" ? mode !== "interval" && mode !== "custom" : false;
        field.hidden = !visible;
      });
      if (weekdays) weekdays.hidden = mode !== "weekly";
      if (customNote) customNote.hidden = mode !== "custom";
      if (mode === "custom" && sentenceLead) sentenceLead.textContent = "Cron";
    };
    const setTime = (hour, minute) => {
      if (!timeInput) return;
      timeInput.value = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    };
    const cronWeekdayNames = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
    const toWeekday = value => {
      if (cronWeekdayNames.includes(value)) return cronWeekdayNames.indexOf(value);
      if (!/^\d+$/.test(value)) return null;
      const numeric = Number(value);
      if (numeric === 7) return 0;
      return numeric >= 0 && numeric <= 6 ? numeric : null;
    };
    const expandWeekdays = field => {
      const result = new Set();
      for (const part of field.split(",")) {
        const range = part.split("-");
        if (range.length === 1) {
          const day = toWeekday(range[0]);
          if (day === null) return null;
          result.add(day);
          continue;
        }
        if (range.length !== 2) return null;
        const start = toWeekday(range[0]);
        const end = toWeekday(range[1]);
        if (start === null || end === null || start > end) return null;
        for (let day = start; day <= end; day += 1) result.add(day);
      }
      return Array.from(result).sort((left, right) => left - right);
    };
    const selectWeekdays = selectedDays => {
      if (!weekdays) return;
      weekdays.querySelectorAll("[data-cron-weekday]").forEach(button => {
        const selected = selectedDays.includes(Number(button.dataset.cronWeekday));
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
      });
    };
    const syncGuidedFromExpression = expression => {
      if (!guided) return false;
      const fields = expression.trim().replace(/\s+/g, " ").toUpperCase().split(" ");
      if (fields.length !== 5) return false;
      const [minuteField, hourField, dayField, monthField, weekdayField] = fields;
      const minuteInterval = minuteField.match(/^\*\/(\d+)$/);
      if (minuteInterval && Number(minuteInterval[1]) <= 59 &&
          hourField === "*" && dayField === "*" && monthField === "*" && weekdayField === "*") {
        setGuidedMode("interval");
        intervalInput.value = minuteInterval[1];
        unitSelect.value = "minute";
      } else if (minuteField === "*" && hourField === "*" && dayField === "*" && monthField === "*" && weekdayField === "*") {
        setGuidedMode("interval");
        intervalInput.value = "1";
        unitSelect.value = "minute";
      } else {
        const hourInterval = hourField.match(/^\*\/(\d+)$/);
        if (minuteField === "0" && hourInterval && Number(hourInterval[1]) <= 23 &&
            dayField === "*" && monthField === "*" && weekdayField === "*") {
          setGuidedMode("interval");
          intervalInput.value = hourInterval[1];
          unitSelect.value = "hour";
        } else if (minuteField === "0" && hourField === "*" && dayField === "*" && monthField === "*" && weekdayField === "*") {
          setGuidedMode("interval");
          intervalInput.value = "1";
          unitSelect.value = "hour";
        } else if (/^\d+$/.test(minuteField) && /^\d+$/.test(hourField) && monthField === "*") {
          setTime(Number(hourField), Number(minuteField));
          if (dayField === "*" && weekdayField === "*") {
            setGuidedMode("daily");
          } else if (dayField === "*" && weekdayField !== "*") {
            const parsedDays = expandWeekdays(weekdayField);
            if (!parsedDays?.length) {
              setGuidedMode("custom");
              setCurrentExpression(expression);
              setGuidedStatus(form.dataset.cronGuidedCustom);
              return false;
            }
            selectWeekdays(parsedDays);
            setGuidedMode("weekly");
          } else if (/^\d+$/.test(dayField) && weekdayField === "*") {
            monthDayInput.value = String(Number(dayField));
            setGuidedMode("monthly");
          } else {
            setGuidedMode("custom");
            setCurrentExpression(expression);
            setGuidedStatus(form.dataset.cronGuidedCustom);
            return false;
          }
        } else {
          setGuidedMode("custom");
          setCurrentExpression(expression);
          setGuidedStatus(form.dataset.cronGuidedCustom);
          return false;
        }
      }
      setCurrentExpression(expression);
      setGuidedStatus(form.dataset.cronGuidedParsed);
      return true;
    };
    const buildGuidedExpression = () => {
      if (guidedMode === "interval") {
        const amount = Math.max(1, Number(intervalInput.value) || 1);
        return unitSelect.value === "hour" ? `0 */${amount} * * *` : `*/${amount} * * * *`;
      }
      const time = timeInput.value || "02:00";
      const [hour, minute] = time.split(":").map(Number);
      if (guidedMode === "weekly") {
        let selected = Array.from(weekdays.querySelectorAll("[data-cron-weekday][aria-pressed='true']"))
          .map(button => button.dataset.cronWeekday);
        if (!selected.length) {
          selected = ["1"];
          selectWeekdays([1]);
        }
        return `${minute} ${hour} * * ${selected.join(",")}`;
      }
      if (guidedMode === "monthly") {
        const day = Math.min(31, Math.max(1, Number(monthDayInput.value) || 1));
        return `${minute} ${hour} ${day} * *`;
      }
      return `${minute} ${hour} * * *`;
    };
    const renderMessage = (state, iconName, message, alert = false) => {
      feedback.dataset.state = state;
      const wrapper = node("div", "cron-feedback__message");
      if (alert) wrapper.setAttribute("role", "alert");
      const icon = node("span");
      icon.dataset.lucide = iconName;
      icon.setAttribute("aria-hidden", "true");
      wrapper.append(icon, node("p", "", message));
      feedback.replaceChildren(wrapper);
      renderIcons(feedback);
    };
    const renderValid = payload => {
      feedback.dataset.state = "valid";
      input.removeAttribute("aria-invalid");
      const result = node("div", "cron-feedback__result");
      const header = node("header");
      const lead = node("div");
      const icon = node("span");
      icon.dataset.lucide = "calendar-clock";
      icon.setAttribute("aria-hidden", "true");
      const copy = node("div");
      copy.append(node("strong", "", payload.summary), node("small", "", payload.timezone));
      lead.append(icon, copy);
      header.append(lead, node("span", "", form.dataset.cronNextLabel));
      result.append(header);
      if (payload.day_or_warning) {
        const warning = node("p", "cron-day-warning");
        const warningIcon = node("span");
        warningIcon.dataset.lucide = "triangle-alert";
        warningIcon.setAttribute("aria-hidden", "true");
        warning.append(warningIcon, document.createTextNode(payload.day_or_warning));
        result.append(warning);
      }
      const times = node("ol");
      (payload.next || []).forEach(item => {
        const listItem = node("li");
        const time = node("time", "", item.label);
        time.dateTime = item.datetime;
        time.dataset.cronTime = "";
        listItem.append(time);
        times.append(listItem);
      });
      result.append(times);
      feedback.replaceChildren(result);
      renderIcons(feedback);
    };
    const renderIdle = () => {
      input.removeAttribute("aria-invalid");
      renderMessage("idle", "info", form.dataset.cronIdle);
    };

    const preview = async ({ normalize = false } = {}) => {
      window.clearTimeout(debounceTimer);
      const expression = input.value.trim();
      if (!expression) {
        requestController?.abort();
        renderIdle();
        syncPresets();
        return;
      }
      requestController?.abort();
      requestController = new AbortController();
      const sequence = ++requestSequence;
      renderMessage("pending", "calendar-clock", form.dataset.cronPending);
      try {
        const response = await fetch(form.dataset.previewAction, {
          method: "POST",
          body: new FormData(form),
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Accept": "application/json" },
          signal: requestController.signal,
        });
        const payload = await response.json();
        if (sequence !== requestSequence) return;
        if (response.ok && payload.valid) {
          if (normalize && payload.normalized_expression) input.value = payload.normalized_expression;
          syncPresets();
          const normalized = payload.normalized_expression || normalizedInput();
          setCurrentExpression(normalized);
          syncGuidedFromExpression(normalized);
          renderValid(payload);
          return payload;
        }
        input.setAttribute("aria-invalid", "true");
        setGuidedStatus(payload.error || form.dataset.cronUnavailable, "error");
        renderMessage("invalid", "circle-x", payload.error || form.dataset.cronUnavailable, true);
      } catch (error) {
        if (error.name === "AbortError" || sequence !== requestSequence) return;
        input.removeAttribute("aria-invalid");
        renderMessage("unavailable", "triangle-alert", form.dataset.cronUnavailable);
      }
    };

    const onInput = () => {
      requestController?.abort();
      requestController = null;
      requestSequence += 1;
      syncPresets();
      setCurrentExpression(normalizedInput());
      setGuidedStatus(form.dataset.cronGuidedWaiting);
      window.clearTimeout(debounceTimer);
      if (!input.value.trim()) {
        renderIdle();
        return;
      }
      renderMessage("pending", "calendar-clock", form.dataset.cronPending);
      debounceTimer = window.setTimeout(() => preview(), 300);
    };
    const onBlur = () => preview({ normalize: true });
    const onSubmit = event => {
      if (!event.submitter?.matches("[data-cron-preview-submit]")) return;
      event.preventDefault();
      preview({ normalize: true });
    };
    const onPreset = event => {
      input.value = event.currentTarget.dataset.cronPreset;
      input.focus();
      syncPresets();
      preview({ normalize: true });
    };
    const onMode = event => {
      setGuidedMode(event.currentTarget.dataset.cronMode);
      const expression = buildGuidedExpression();
      input.value = expression;
      setCurrentExpression(expression);
      setGuidedStatus(form.dataset.cronGuidedSynced);
      preview({ normalize: true });
    };
    const onGuidedControl = () => {
      if (!guidedMode || guidedMode === "custom") return;
      const expression = buildGuidedExpression();
      input.value = expression;
      setCurrentExpression(expression);
      setGuidedStatus(form.dataset.cronGuidedSynced);
      preview({ normalize: true });
    };
    const onWeekday = event => {
      const selected = event.currentTarget.getAttribute("aria-pressed") !== "true";
      event.currentTarget.classList.toggle("is-active", selected);
      event.currentTarget.setAttribute("aria-pressed", String(selected));
      onGuidedControl();
    };
    const onParse = () => {
      input.focus();
      preview({ normalize: true });
    };

    input.addEventListener("input", onInput);
    input.addEventListener("blur", onBlur);
    form.addEventListener("submit", onSubmit);
    presets.forEach(button => button.addEventListener("click", onPreset));
    modeButtons.forEach(button => button.addEventListener("click", onMode));
    [intervalInput, unitSelect, monthDayInput, timeInput].filter(Boolean).forEach(control => {
      control.addEventListener("input", onGuidedControl);
      control.addEventListener("change", onGuidedControl);
    });
    weekdays?.querySelectorAll("[data-cron-weekday]").forEach(button => button.addEventListener("click", onWeekday));
    parseButton?.addEventListener("click", onParse);
    syncPresets();
    if (guided) {
      guided.hidden = false;
      if (!syncGuidedFromExpression(normalizedInput())) setGuidedMode(normalizedInput() ? "custom" : "daily");
    }
    if (input.value.trim() && feedback.dataset.state === "idle") preview();

    cleanups.push(() => {
      window.clearTimeout(debounceTimer);
      requestController?.abort();
      input.removeEventListener("input", onInput);
      input.removeEventListener("blur", onBlur);
      form.removeEventListener("submit", onSubmit);
      presets.forEach(button => button.removeEventListener("click", onPreset));
      modeButtons.forEach(button => button.removeEventListener("click", onMode));
      [intervalInput, unitSelect, monthDayInput, timeInput].filter(Boolean).forEach(control => {
        control.removeEventListener("input", onGuidedControl);
        control.removeEventListener("change", onGuidedControl);
      });
      weekdays?.querySelectorAll("[data-cron-weekday]").forEach(button => button.removeEventListener("click", onWeekday));
      parseButton?.removeEventListener("click", onParse);
    });
  }

  function pingPayloadSize(format,value){
    try{
      if(format==='none')return 0;
      if(format==='text')return new TextEncoder().encode(value).byteLength;
      if(format==='hex'){
        const compact=value.replace(/\s/g,'');
        if(compact.length%2||!/^[0-9a-f]*$/i.test(compact))return null;
        return compact.length/2;
      }
      if(format==='base64')return Uint8Array.from(atob(value.trim()),character=>character.charCodeAt(0)).byteLength;
    }catch(_){}
    return null;
  }

  function initWebsiteMonitorForm(form){
    const kind=form.querySelector('[data-monitor-kind]');
    const frequency=form.querySelector('[data-monitor-frequency]');
    const httpFields=form.querySelector('[data-http-monitor-fields]');
    const websocketFields=form.querySelector('[data-websocket-monitor-fields]');
    const url=form.querySelector('[data-monitor-url]');
    const urlHint=form.querySelector('[data-monitor-url-hint]');
    const httpMethod=form.querySelector('[data-http-method]');
    const httpBody=form.querySelector('[data-http-body-field]');
    const httpPostField=form.querySelector('[data-http-post-field]');
    const httpSuccessMode=form.querySelector('[data-http-success-mode]');
    const exactStatuses=form.querySelector('[data-exact-statuses-field]');
    const websocketSuccess=form.querySelector('[data-websocket-success]');
    const messageFields=form.querySelector('[data-websocket-message-fields]');
    const pingFields=form.querySelector('[data-websocket-ping-fields]');
    const sendType=form.querySelector('[data-websocket-send-type]');
    const sendPayload=form.querySelector('[data-websocket-send-payload]');
    const sendPayloadLabel=form.querySelector('[data-send-payload-label]');
    const sendPayloadHint=form.querySelector('[data-send-payload-hint]');
    const receiveType=form.querySelector('[name="receive_type"]');
    const expectedMessage=form.querySelector('[name="expected_message"]');
    const expectedMessageLabel=form.querySelector('[data-expected-message-label]');
    const expectedMessageHint=form.querySelector('[data-expected-message-hint]');
    const pingFormat=form.querySelector('[name="ping_payload_format"]');
    const pingPayload=form.querySelector('[name="ping_payload"]');
    const pingPayloadField=form.querySelector('[data-ping-payload-field]');
    const pingCount=form.querySelector('[data-ping-byte-count]');
    const setSection=(section,visible)=>{
      if(!section)return;
      section.hidden=!visible;
      for(const control of section.querySelectorAll('input,select,textarea'))control.disabled=!visible;
    };
    const updatePingCount=()=>{
      if(!pingCount||!pingFormat||!pingPayload)return;
      const size=pingPayloadSize(pingFormat.value,pingPayload.value);
      pingCount.textContent=size==null?` · ${form.dataset.pingInvalid||'Invalid input format'}`:` · ${form.dataset.pingDecoded||'Decoded'} ${size} / 125 ${form.dataset.pingBytes||'bytes'}`;
      pingCount.classList.toggle('field-error',size==null||size>125);
      pingPayload.setCustomValidity(size==null?(form.dataset.pingFormatMismatch||'The Ping payload does not match the selected input format'):size>125?(form.dataset.pingTooLarge||'The decoded Ping payload cannot exceed 125 bytes'):'');
    };
    const sync=()=>{
      const isWebSocket=kind?.value==='websocket';
      setSection(httpFields,!isWebSocket);
      setSection(websocketFields,isWebSocket);
      if(url)url.placeholder=isWebSocket?(form.dataset.websocketPlaceholder||'wss://example.com/socket'):(form.dataset.httpPlaceholder||'https://example.com/health');
      if(urlHint)urlHint.textContent=isWebSocket?(form.dataset.websocketAddressHint||'Use ws:// or wss://'):(form.dataset.httpAddressHint||'Use http:// or https://');
      if(!isWebSocket){
        const isPost=httpMethod?.value==='POST';
        setSection(httpPostField,isPost);
        setSection(httpBody,isPost);
        setSection(exactStatuses,httpSuccessMode?.value==='exact');
      }else{
        const condition=websocketSuccess?.value;
        const messageCondition=condition==='any-message'||condition==='matching-message';
        setSection(messageFields,messageCondition);
        setSection(pingFields,condition==='ping-pong');
        setSection(sendPayload,messageCondition&&sendType?.value!=='none');
        setSection(expectedMessage?.closest('label'),messageCondition&&condition==='matching-message');
        setSection(pingPayloadField,condition==='ping-pong'&&pingFormat?.value!=='none');
        if(expectedMessage)expectedMessage.required=condition==='matching-message';
        if(receiveType)receiveType.required=condition==='matching-message';
        const sendsBinary=sendType?.value==='binary';
        const receivesBinary=receiveType?.value==='binary';
        if(sendPayloadLabel)sendPayloadLabel.textContent=sendsBinary?(form.dataset.sendBinaryLabel||'Binary payload'):(form.dataset.sendTextLabel||'Text payload');
        if(sendPayloadHint)sendPayloadHint.textContent=sendsBinary?(form.dataset.sendBinaryHint||'Enter Base64-encoded bytes.'):(form.dataset.sendTextHint||'Enter UTF-8 text.');
        if(expectedMessageLabel)expectedMessageLabel.textContent=receivesBinary?(form.dataset.expectedBinaryLabel||'Expected binary message'):(form.dataset.expectedTextLabel||'Expected text message');
        if(expectedMessageHint)expectedMessageHint.textContent=receivesBinary?(form.dataset.expectedBinaryHint||'Enter Base64-encoded bytes.'):(form.dataset.expectedTextHint||'Enter UTF-8 text.');
      }
      updatePingCount();
    };
    const kindChanged=()=>{
      if(frequency){
        if(kind.value==='websocket'&&frequency.value==='60')frequency.value='300';
        else if(kind.value==='http'&&frequency.value==='300')frequency.value='60';
      }
      sync();
    };
    kind?.addEventListener('change',kindChanged);
    httpMethod?.addEventListener('change',sync);
    httpSuccessMode?.addEventListener('change',sync);
    websocketSuccess?.addEventListener('change',sync);
    sendType?.addEventListener('change',sync);
    receiveType?.addEventListener('change',sync);
    pingFormat?.addEventListener('change',sync);
    pingPayload?.addEventListener('input',updatePingCount);
    sync();
    return ()=>{
      kind?.removeEventListener('change',kindChanged);
      httpMethod?.removeEventListener('change',sync);
      httpSuccessMode?.removeEventListener('change',sync);
      websocketSuccess?.removeEventListener('change',sync);
      sendType?.removeEventListener('change',sync);
      receiveType?.removeEventListener('change',sync);
      pingFormat?.removeEventListener('change',sync);
      pingPayload?.removeEventListener('input',updatePingCount);
    };
  }

  function initWebsiteNginx(root){
    const form=root.querySelector('form[action="/monitor/websites/nginx/import"]');
    if(!form)return ()=>{};
    const selectAll=form.querySelector('[data-nginx-select-all]');
    const candidates=[...form.querySelectorAll('[data-nginx-candidate]:not(:disabled)')];
    const count=form.querySelector('[data-nginx-selected-count]');
    const button=form.querySelector('[data-nginx-import-button]');
    const buttonCount=form.querySelector('[data-nginx-import-count]');
    const sync=()=>{
      const selected=candidates.filter(candidate=>candidate.checked).length;
      if(count)count.textContent=String(selected);
      if(buttonCount)buttonCount.textContent=`(${selected})`;
      if(button)button.disabled=selected===0;
      if(selectAll){
        selectAll.checked=candidates.length>0&&selected===candidates.length;
        selectAll.indeterminate=selected>0&&selected<candidates.length;
        selectAll.disabled=candidates.length===0;
      }
    };
    const onSelectAll=()=>{
      candidates.forEach(candidate=>{candidate.checked=selectAll.checked});
      sync();
    };
    const onChange=event=>{
      if(event.target.matches('[data-nginx-candidate]'))sync();
    };
    const onSubmit=async event=>{
      if(!window.fetch||button?.disabled)return;
      event.preventDefault();
      const original=button?.innerHTML;
      if(button){
        button.disabled=true;
        button.setAttribute('aria-busy','true');
        button.textContent=button.dataset.pendingLabel||'';
      }
      try{
        const response=await fetch(form.action,{
          method:'POST',
          body:new FormData(form),
          credentials:'same-origin',
          headers:{Accept:'application/json'}
        });
        const payload=await response.json().catch(()=>null);
        if(!response.ok)throw new Error(payload?.error?.message||'Import failed');
        const imported=payload?.importedCount??0;
        const success=document.createElement('section');
        success.className='nginx-import-success';
        success.setAttribute('role','status');
        const icon=document.createElement('span');
        icon.dataset.lucide='check';
        icon.setAttribute('aria-hidden','true');
        const copy=document.createElement('div');
        const title=document.createElement('h2');
        title.textContent=root.dataset.successTitle||'Websites added';
        const description=document.createElement('p');
        description.textContent=`${imported} ${root.dataset.successDescription||''}`;
        copy.append(title,description);
        const ledger=document.createElement('a');
        ledger.className='button button--primary';
        ledger.href=safeInternalURL(payload?.redirectURL,'/monitor/websites');
        ledger.textContent=root.dataset.viewLedger||'View website ledger';
        success.append(icon,copy,ledger);
        form.previousElementSibling?.matches('.nginx-warnings')&&form.previousElementSibling.remove();
        form.replaceWith(success);
        renderIcons(success);
        success.querySelector('a')?.focus();
      }catch(error){
        let alert=root.querySelector('.page-error[data-nginx-import-error]');
        if(!alert){
          alert=document.createElement('p');
          alert.className='page-error';
          alert.dataset.nginxImportError='';
          alert.setAttribute('role','alert');
          form.before(alert);
        }
        alert.textContent=error?.message||'Import failed';
        if(button){
          button.innerHTML=original;
          button.removeAttribute('aria-busy');
        }
        sync();
      }
    };
    selectAll?.addEventListener('change',onSelectAll);
    form.addEventListener('change',onChange);
    form.addEventListener('submit',onSubmit);
    sync();
    return ()=>{
      selectAll?.removeEventListener('change',onSelectAll);
      form.removeEventListener('change',onChange);
      form.removeEventListener('submit',onSubmit);
    };
  }

  function initWebsiteConfigTransfer(root){
    const form=root.querySelector('[data-website-selection-form]');
    if(!form)return ()=>{};
    const selectAll=form.querySelector('[data-website-select-all]');
    const candidates=[...form.querySelectorAll('[data-website-selection]:not(:disabled)')];
    const count=form.querySelector('[data-website-selected-count]');
    const button=form.querySelector('[data-website-selection-submit]');
    const buttonCount=form.querySelector('[data-website-submit-count]');
    const sync=()=>{
      const selected=candidates.filter(candidate=>candidate.checked).length;
      if(count)count.textContent=String(selected);
      if(buttonCount)buttonCount.textContent=`(${selected})`;
      if(button)button.disabled=selected===0;
      if(selectAll){
        selectAll.checked=candidates.length>0&&selected===candidates.length;
        selectAll.indeterminate=selected>0&&selected<candidates.length;
        selectAll.disabled=candidates.length===0;
      }
    };
    const onSelectAll=()=>{
      candidates.forEach(candidate=>{candidate.checked=selectAll.checked});
      sync();
    };
    const onChange=event=>{
      if(event.target.matches('[data-website-selection]'))sync();
    };
    selectAll?.addEventListener('change',onSelectAll);
    form.addEventListener('change',onChange);
    sync();
    return ()=>{
      selectAll?.removeEventListener('change',onSelectAll);
      form.removeEventListener('change',onChange);
    };
  }

  function websiteSnapshotChanged(root,payload){
    if(root.matches('[data-website-detail]')){
      return root.dataset.monitorState!==payload.State||
        root.dataset.monitorLatest!==payload.LatestLabel||
        root.dataset.monitorSummary!==payload.LatestSummary||
        root.dataset.monitorLatency!==payload.LatencyLabel||
        root.dataset.monitorChecked!==String(payload.CheckedToken);
    }
    return root.dataset.monitorRevision!==payload.revision;
  }

  function initWebsiteMonitoring(root){
    let stopped=false;
    let busy=false;
    let dragged;
    let checkController;
    const status=root.querySelector('[data-reorder-status]');
    let refreshStatus=root.querySelector('[data-website-refresh-status]');
    const refreshControl=root.querySelector('[data-website-refresh]');
    const ledgers=()=>[...root.querySelectorAll('[data-website-ledger]')];
    const initialOrder=new Map(ledgers().map(ledger=>[ledger,[...ledger.querySelectorAll('[data-monitor-id]')].map(row=>row.dataset.monitorId)]));
    const rows=()=>[...root.querySelectorAll('[data-monitor-id]')];
    const updateMoveButtons=()=>{
      ledgers().forEach(ledger=>{
        const current=[...ledger.querySelectorAll('[data-monitor-id]')];
        current.forEach((row,index)=>{
          const buttons=row.querySelectorAll('[data-reorder-move-form] button');
          if(buttons[0])buttons[0].disabled=index===0;
          if(buttons[1])buttons[1].disabled=index===current.length-1;
        });
      });
    };
    const markOrderChanged=()=>{
      updateMoveButtons();
      if(status)status.textContent='';
    };
    const saveOrder=async()=>{
      if(!root.dataset.reorderUrl)return;
      const body=new URLSearchParams({csrf_token:root.dataset.csrfToken||''});
      for(const row of rows())body.append('id',row.dataset.monitorId);
      if(status)status.textContent=root.dataset.reorderSaving||'Saving order…';
      try{
        const response=await fetch(root.dataset.reorderUrl,{method:'POST',body,headers:{Accept:'text/plain'}});
        if(!response.ok)throw new Error(await response.text());
        if(status)status.textContent=root.dataset.reorderSaved||'Order saved';
        await navigate('/monitor/websites',true);
      }catch(_){
        if(status)status.textContent=root.dataset.reorderFailed||'Order was not saved. Restoring the list.';
        initialOrder.forEach((ids,ledger)=>ids.forEach(id=>{
          const row=rows().find(candidate=>candidate.dataset.monitorId===id);
          if(row)ledger.append(row);
        }));
        updateMoveButtons();
      }
    };
    if(root.dataset.reorderUrl){
      const onMove=event=>{
        const form=event.target.closest('[data-reorder-move-form]');
        if(!form)return;
        event.preventDefault();
        const row=form.closest('[data-monitor-id]');
		const ledger=row?.closest('[data-website-ledger]');
        const direction=event.submitter?.value;
        if(!row||!direction)return;
        if(direction==='up'&&row.previousElementSibling?.matches('[data-monitor-id]'))ledger.insertBefore(row,row.previousElementSibling);
        if(direction==='down'&&row.nextElementSibling?.matches('[data-monitor-id]'))ledger.insertBefore(row.nextElementSibling,row);
        row.focus();
        markOrderChanged();
      };
      const onFinish=()=>saveOrder();
      const onCancel=()=>navigate('/monitor/websites',true);
      const onReorderKey=event=>{
        const row=event.target.closest('[data-monitor-id]');
		const ledger=row?.closest('[data-website-ledger]');
        if(!row||!['ArrowUp','ArrowDown'].includes(event.key))return;
        event.preventDefault();
        if(event.key==='ArrowUp'&&row.previousElementSibling?.matches('[data-monitor-id]'))ledger.insertBefore(row,row.previousElementSibling);
        if(event.key==='ArrowDown'&&row.nextElementSibling?.matches('[data-monitor-id]'))ledger.insertBefore(row.nextElementSibling,row);
        row.focus();
        markOrderChanged();
      };
      root.addEventListener('submit',onMove);
      root.querySelector('[data-reorder-finish]')?.addEventListener('click',onFinish);
      root.querySelector('[data-reorder-cancel]')?.addEventListener('click',onCancel);
      root.addEventListener('keydown',onReorderKey);
      for(const row of rows()){
        row.addEventListener('dragstart',event=>{
          dragged=row;
          row.classList.add('is-dragging');
          event.dataTransfer.effectAllowed='move';
          event.dataTransfer.setData('text/plain',row.dataset.monitorId);
        });
        row.addEventListener('dragend',()=>{
          row.classList.remove('is-dragging');
          dragged=undefined;
        });
        row.addEventListener('dragover',event=>{
		  if(!dragged||dragged===row||dragged.parentElement!==row.parentElement)return;
          event.preventDefault();
          const before=event.clientY<row.getBoundingClientRect().top+row.offsetHeight/2;
          row.parentElement.insertBefore(dragged,before?row:row.nextSibling);
        });
        row.addEventListener('drop',event=>{event.preventDefault();markOrderChanged()});
      }
      updateMoveButtons();
      return ()=>{
        stopped=true;
        root.removeEventListener('submit',onMove);
        root.querySelector('[data-reorder-finish]')?.removeEventListener('click',onFinish);
        root.querySelector('[data-reorder-cancel]')?.removeEventListener('click',onCancel);
        root.removeEventListener('keydown',onReorderKey);
      };
    }
    const surfaceTaskURL=root.closest('.task-panel')?taskPanelState?.taskURL:'';
    const backgroundSurfaceBlocked=()=>!surfaceTaskURL&&Boolean(taskPanelState);
    const reloadCurrentSurface=async(preferredFocusKey='')=>{
      if(stopped||!root.isConnected||backgroundSurfaceBlocked())return;
      if(surfaceTaskURL){
        if(taskPanelState?.taskURL===surfaceTaskURL&&taskPanelState.host.contains(root)){
          const nextRoot=await refreshTaskPanelMain(surfaceTaskURL,'website-detail',preferredFocusKey);
          const nextStatus=nextRoot?.querySelector('[data-website-refresh-status]');
          if(nextStatus)nextStatus.textContent=nextRoot.dataset.refreshedLabel||'';
        }
        return;
      }
      const result=await fetchDocument(location.href,{cache:'no-store'});
      const nextRoot=result.document?.querySelector('[data-website-monitoring]');
      const nextData=nextRoot?.querySelector('[data-website-data]');
      const currentData=root.querySelector('[data-website-data]');
      if(!result.response.ok||!nextRoot||!nextData||!currentData)throw new Error(root.dataset.refreshFailed||'');
      currentData.replaceWith(document.importNode(nextData,true));
      // The root stays mounted, so carry forward the revision of the new list.
      root.dataset.monitorRevision=nextRoot.dataset.monitorRevision||'';
      refreshStatus=root.querySelector('[data-website-refresh-status]');
      renderIcons(root);
      localizeTimes(root);
    };
    const openRowDetail=target=>{
      const row=target.closest('[data-detail-href]');
      if(!row||target.closest('a,button,input,select,textarea,form'))return;
      if(matchMedia('(min-width: 761px)').matches)openTask(row.dataset.detailHref,true,row);
      else navigate(row.dataset.detailHref,true);
    };
    const onLedgerClick=event=>openRowDetail(event.target);
    const onLedgerKey=event=>{
      if(!event.target.matches('[data-detail-href]')||!['Enter',' '].includes(event.key))return;
      event.preventDefault();
      openRowDetail(event.target);
    };
    root.addEventListener('click',onLedgerClick);
    root.addEventListener('keydown',onLedgerKey);
    const checkForm=root.querySelector('[data-website-check-form]');
    const onCheck=async event=>{
      event.preventDefault();
      if(busy)return;
      const button=event.submitter||checkForm.querySelector('button');
      const original=button.textContent;
      const startingToken=root.dataset.monitorChecked;
      const controller=new AbortController();
      checkController?.abort();
      checkController=controller;
      busy=true;
      button.disabled=true;
      button.setAttribute('aria-busy','true');
      button.textContent=checkForm.dataset.checkingLabel||original;
      try{
        const response=await fetch(checkForm.action,{method:'POST',body:new FormData(checkForm),credentials:'same-origin',signal:controller.signal});
        if(!response.ok)throw new Error(await response.text());
        const configuredTimeout=Number(checkForm.dataset.checkTimeoutMs)||30000;
        const deadline=Date.now()+Math.max(15000,configuredTimeout+10000);
        let completed=false;
        while(Date.now()<deadline){
          await new Promise(resolve=>setTimeout(resolve,500));
          if(stopped||controller.signal.aborted)return;
          const result=await fetch(root.dataset.statusUrl,{headers:{Accept:'application/json'},cache:'no-store',signal:controller.signal});
          if(!result.ok)continue;
          const snapshot=await result.json();
          const token=String(snapshot.CheckedToken??snapshot.checkedToken??'');
          if(token&&token!==startingToken){
            completed=true;
            break;
          }
        }
        if(!completed)throw new Error(root.dataset.refreshFailed||'The latest check result is not available yet.');
        if(stopped||controller.signal.aborted||!root.isConnected)return;
        button.textContent=checkForm.dataset.completeLabel||original;
        await new Promise(resolve=>setTimeout(resolve,650));
        if(stopped||controller.signal.aborted||!root.isConnected)return;
        busy=false;
        await reloadCurrentSurface('check');
      }catch(error){
        if(error?.name==='AbortError')return;
        busy=false;
        button.disabled=false;
        button.removeAttribute('aria-busy');
        button.textContent=original;
        if(refreshStatus)refreshStatus.textContent=error?.message||root.dataset.refreshFailed||'';
      }
    };
    checkForm?.addEventListener('submit',onCheck);
    const refresh=async(manual=false)=>{
      if(stopped||busy||document.hidden||backgroundSurfaceBlocked())return;
      busy=true;
      if(manual){
        refreshControl?.setAttribute('aria-busy','true');
        refreshControl?.setAttribute('aria-disabled','true');
      }
      try{
        const response=await fetch(root.dataset.statusUrl,{headers:{Accept:'application/json'},cache:'no-store'});
        if(!response.ok)throw new Error('status refresh failed');
        const payload=await response.json();
        if(refreshStatus)refreshStatus.textContent='';
        if(!stopped&&websiteSnapshotChanged(root,payload))await reloadCurrentSurface();
      }catch(_){
        if(refreshStatus)refreshStatus.textContent=root.dataset.refreshFailed||'';
      }
      busy=false;
      if(manual){
        refreshControl?.removeAttribute('aria-busy');
        refreshControl?.removeAttribute('aria-disabled');
      }
    };
    const onManualRefresh=event=>{
      event.preventDefault();
      refresh(true);
    };
    refreshControl?.addEventListener('click',onManualRefresh);
    const timer=setInterval(refresh,10000);
    const visibility=()=>{if(!document.hidden)refresh()};
    document.addEventListener('visibilitychange',visibility);
    return ()=>{
      stopped=true;
      checkController?.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange',visibility);
      refreshControl?.removeEventListener('click',onManualRefresh);
      root.removeEventListener('click',onLedgerClick);
      root.removeEventListener('keydown',onLedgerKey);
      checkForm?.removeEventListener('submit',onCheck);
    };
  }

  function initEmbeddingSettings(scope, cleanups) {
    const mode = scope.querySelector('#embedding-mode');
    const origins = scope.querySelector('#embedding-origins')?.closest('label');
    if (!mode || !origins) return;
    const update = () => { origins.hidden = mode.value !== 'specific'; };
    mode.addEventListener('change', update);
    update();
    cleanups.push(() => mode.removeEventListener('change', update));
  }

  function initDisplaySettings(cleanups, scope = document) {
    // Initialize browser preferences within the active drawer, without touching background controls.
    const root = scope.matches?.('[data-display-settings]') ? scope : scope.querySelector('[data-display-settings]');
    if (!root) return;
    const options = Array.from(root.querySelectorAll('input[name="website_fault_color"]'));
    const selected = readWebsiteFaultColor();
    options.forEach(option => {
      option.checked = option.value === selected;
      const onChange = () => {
        if (!option.checked) return;
        applyWebsiteFaultColor(option.value);
        try {
          localStorage.setItem(websiteFaultColorKey, option.value);
        } catch {
          // The visual preference remains active for this page when storage is unavailable.
        }
      };
      option.addEventListener("change", onChange);
      cleanups.push(() => option.removeEventListener("change", onChange));
    });
  }

  function initLiveLog(cleanups) {
    const root = document.querySelector("[data-live-log-viewer]");
    if (!root) return;
    const output = root.querySelector("[data-log-output]");
    const historySentinel = root.querySelector("[data-log-history-sentinel]");
    const historyLabel = root.querySelector("[data-log-history-label]");
    const state = root.querySelector("[data-log-state]");
    const stateLabel = root.querySelector("[data-log-state-label]");
    const pause = root.querySelector("[data-log-pause]");
    const pauseLabel = root.querySelector("[data-log-pause-label]");
    const autoFollow = root.querySelector("[data-log-autofollow]");
    const jumpTop = root.querySelector("[data-log-jump-top]");
    const copyButton = root.querySelector("[data-log-copy]");
    const copyLabel = root.querySelector("[data-log-copy-label]");
    const clearButton = root.querySelector("[data-log-clear]");
    const newLinesButton = root.querySelector("[data-log-new-lines]");
    const newLinesLabel = root.querySelector("[data-log-new-lines-label]");
    if (!output || !historySentinel) return;

    const MAX_LOG_ENTRIES = 20000;
    const MAX_LOG_BYTES = 16 * 1024 * 1024;
    const textEncoder = new TextEncoder();
    let before = "";
    let hasMore = true;
    let historyLoading = false;
    let initialLoaded = false;
    let eventSource = null;
    let lastCursor = "";
    let loadedBytes = 0;
    let paused = false;
    let complete = false;
    let shouldFollow = true;
    let unseenLines = 0;
    let disposed = false;

    const setState = (name, label = "") => {
      if (state) state.dataset.state = name;
      if (stateLabel) {
        const fallback = root.dataset[`logLabel${name.charAt(0).toUpperCase()}${name.slice(1)}`];
        stateLabel.textContent = label || fallback || name;
      }
    };
    const localizedState = name => {
      if (!name) return "";
      return root.dataset[`logLabel${name.charAt(0).toUpperCase()}${name.slice(1)}`] || "";
    };

    const scrollToLatest = behavior => {
      output.scrollTo({ top: output.scrollHeight, behavior });
    };

    const updateNewLines = () => {
      if (!newLinesButton || !newLinesLabel) return;
      newLinesButton.hidden = unseenLines === 0 || shouldFollow;
      newLinesLabel.textContent = unseenLines
        ? `${unseenLines} ${root.dataset.logLabelNewLines || "new lines"}`
        : "";
    };

    const setAutoFollow = enabled => {
      shouldFollow = enabled;
      autoFollow?.setAttribute("aria-pressed", String(enabled));
      root.classList.toggle("is-following", enabled);
      if (enabled) {
        unseenLines = 0;
        updateNewLines();
        scrollToLatest("smooth");
      }
    };

    const entryBytes = entry => textEncoder.encode(entry.text || "").byteLength;

    const createEntryRow = entry => {
      const row = document.createElement("div");
      row.className = "live-log-entry";
      row.dataset.severity = entry.severity || "normal";
      row.dataset.source = entry.source || "combined";
      row.dataset.cursor = entry.cursor || "";
      row.dataset.logText = entry.text || "";
      row.dataset.logBytes = String(entryBytes(entry));
      if (entry.continuation) row.dataset.continuation = "true";
      if (entry.encodingError) row.dataset.encodingError = "true";

      const time = document.createElement("time");
      time.className = "live-log-entry__time";
      if (entry.time) {
        const timestamp = new Date(entry.time);
        if (!Number.isNaN(timestamp.valueOf())) {
          time.dateTime = timestamp.toISOString();
          time.textContent = new Intl.DateTimeFormat(locale(), {
            hour: "2-digit", minute: "2-digit", second: "2-digit",
            fractionalSecondDigits: 3, hour12: false
          }).format(timestamp);
        }
      }
      if (!time.textContent) time.textContent = "—";

      const level = document.createElement("strong");
      level.className = "live-log-entry__level";
      level.textContent = row.dataset.severity === "error"
        ? "ERROR"
        : row.dataset.severity === "warning" ? "WARN" : "INFO";

      const source = document.createElement("span");
      source.className = "live-log-entry__source";
      source.textContent = String(entry.source || "combined").toUpperCase();

      const message = document.createElement("span");
      message.className = "live-log-entry__message";
      message.textContent = entry.text || "";
      row.append(time, level, source, message);
      return row;
    };

    const trimEntries = () => {
      let rows = output.querySelectorAll(".live-log-entry");
      let trimmed = false;
      while (rows.length > MAX_LOG_ENTRIES || loadedBytes > MAX_LOG_BYTES) {
        const row = rows[0];
        if (!row) break;
        loadedBytes -= Number(row.dataset.logBytes) || 0;
        row.remove();
        trimmed = true;
        rows = output.querySelectorAll(".live-log-entry");
      }
      if (trimmed) {
        const oldestRetained = rows[0];
        if (oldestRetained?.dataset.cursor) before = oldestRetained.dataset.cursor;
        hasMore = true;
      }
    };

    const appendEntries = (entries, older = false) => {
      if (!Array.isArray(entries) || entries.length === 0) return;
      const fragment = document.createDocumentFragment();
      entries.forEach(entry => {
        const row = createEntryRow(entry);
        loadedBytes += Number(row.dataset.logBytes) || 0;
        fragment.append(row);
        if (!older && entry.cursor) lastCursor = entry.cursor;
      });
      if (older) {
        const previousHeight = output.scrollHeight;
        output.insertBefore(fragment, historySentinel.nextSibling);
        output.scrollTop += output.scrollHeight - previousHeight;
      } else {
        output.append(fragment);
        if (shouldFollow) {
          unseenLines = 0;
          scrollToLatest(initialLoaded ? "smooth" : "auto");
        } else {
          unseenLines += entries.length;
        }
        updateNewLines();
      }
      trimEntries();
    };

    const addNotice = (tone, message) => {
      if (!message) return;
      const notice = document.createElement("div");
      notice.className = "live-log-notice";
      notice.dataset.tone = tone;
      notice.setAttribute("role", tone === "error" ? "alert" : "status");
      notice.textContent = message;
      output.append(notice);
      if (shouldFollow) scrollToLatest("smooth");
    };

    const loadHistory = async (initial = false) => {
      if (historyLoading || (!initial && !hasMore)) return;
      historyLoading = true;
      historySentinel.dataset.state = "loading";
      try {
        const url = new URL(root.dataset.logHistoryUrl, location.href);
        if (!initial && before) url.searchParams.set("before", before);
        const response = await fetch(url, {
          credentials: "same-origin", cache: "no-store",
          headers: { Accept: "application/json" }
        });
        if (!response.ok) throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
        const page = await response.json();
        if (page.sourceVersion && root.dataset.logSourceVersion &&
            page.sourceVersion !== root.dataset.logSourceVersion) {
          addNotice("gap", localizedState("gap") || "Log continuity could not be verified.");
        }
        before = page.before || "";
        hasMore = Boolean(page.hasMore);
        appendEntries(page.entries || [], !initial);
        if (initial && page.entries?.length) {
          lastCursor = page.entries[page.entries.length - 1].cursor || "";
        }
        historySentinel.dataset.state = hasMore ? "ready" : "complete";
        if (historyLabel) {
          historyLabel.textContent = hasMore
            ? root.dataset.logLabelLoadingHistory || "Load earlier output"
            : root.dataset.logLabelHistoryEnd || "Beginning of available output";
        }
      } catch (error) {
        historySentinel.dataset.state = "error";
        if (historyLabel) historyLabel.textContent = error.message;
        setState("error", error.message);
      } finally {
        historyLoading = false;
      }
    };

    const parseEvent = event => {
      try {
        return JSON.parse(event.data);
      } catch {
        return null;
      }
    };

    const closeEvents = () => {
      eventSource?.close();
      eventSource = null;
    };

    const connect = () => {
      if (disposed || paused || complete || !window.EventSource) return;
      closeEvents();
      const url = new URL(root.dataset.logEventsUrl, location.href);
      if (lastCursor) url.searchParams.set("after", lastCursor);
      setState("connecting");
      eventSource = new EventSource(url.href);
      eventSource.addEventListener("entry", event => {
        const payload = parseEvent(event);
        if (!payload?.entry) return;
        appendEntries([payload.entry]);
      });
      eventSource.addEventListener("state", event => {
        const payload = parseEvent(event);
        if (!payload) return;
        if (payload.state === "live") {
          setState("live");
          return;
        }
        const connectionState = payload.state === "error" ? "error" : "reconnecting";
        const message = payload.state === "error"
          ? payload.message || localizedState("error")
          : localizedState(payload.state) || payload.state;
        setState(connectionState, message);
        addNotice(payload.state === "error" ? "error" : "state", message);
      });
      eventSource.addEventListener("gap", () => {
        const message = localizedState("gap") || "Log continuity could not be verified.";
        setState("reconnecting", message);
        addNotice("gap", message);
      });
      eventSource.addEventListener("complete", () => {
        complete = true;
        closeEvents();
        const message = localizedState("complete") || "Complete";
        setState("complete", message);
        addNotice("state", message);
      });
      eventSource.addEventListener("error", () => {
        if (!paused && !complete) setState("reconnecting");
      });
    };

    const onScroll = () => {
      const distanceFromBottom = output.scrollHeight - output.scrollTop - output.clientHeight;
      if (distanceFromBottom > 64 && shouldFollow) setAutoFollow(false);
      if (output.scrollTop < 48 && hasMore) loadHistory(false);
    };
    const onPause = () => {
      paused = !paused;
      if (paused) {
        closeEvents();
        setState("paused");
      } else {
        complete = false;
        connect();
      }
      if (pauseLabel) pauseLabel.textContent = paused
        ? root.dataset.logLabelResume || "Resume"
        : root.dataset.logLabelPause || "Pause";
      pause?.setAttribute("aria-pressed", String(paused));
    };
    const onAutoFollow = () => setAutoFollow(!shouldFollow);
    const onJumpTop = () => {
      setAutoFollow(false);
      output.scrollTo({ top: 0, behavior: "auto" });
      loadHistory(false);
      output.focus({ preventScroll: true });
    };
    const onNewLines = () => setAutoFollow(true);
    const onClear = () => {
      output.querySelectorAll(".live-log-entry,.live-log-notice").forEach(row => row.remove());
      loadedBytes = 0;
      unseenLines = 0;
      updateNewLines();
    };
    const onCopy = async () => {
      const text = Array.from(output.querySelectorAll(".live-log-entry"))
        .map(row => row.dataset.logText || "")
        .join("\n");
      try {
        await copyTextToClipboard(text);
        if (copyLabel) copyLabel.textContent = root.dataset.logLabelCopied || "Copied";
        window.setTimeout(() => {
          if (copyLabel) copyLabel.textContent = root.dataset.logLabelCopy || "Copy";
        }, 1500);
      } catch {
        copyButton?.focus();
      }
    };

    output.addEventListener("scroll", onScroll, { passive: true });
    pause?.addEventListener("click", onPause);
    autoFollow?.addEventListener("click", onAutoFollow);
    jumpTop?.addEventListener("click", onJumpTop);
    newLinesButton?.addEventListener("click", onNewLines);
    clearButton?.addEventListener("click", onClear);
    copyButton?.addEventListener("click", onCopy);
    setAutoFollow(true);

    loadHistory(true).finally(() => {
      if (disposed) return;
      initialLoaded = true;
      scrollToLatest("auto");
      connect();
    });

    cleanups.push(() => {
      disposed = true;
      closeEvents();
      output.removeEventListener("scroll", onScroll);
      pause?.removeEventListener("click", onPause);
      autoFollow?.removeEventListener("click", onAutoFollow);
      jumpTop?.removeEventListener("click", onJumpTop);
      newLinesButton?.removeEventListener("click", onNewLines);
      clearButton?.removeEventListener("click", onClear);
      copyButton?.removeEventListener("click", onCopy);
    });
  }

  function initStaticLogControls(cleanups) {
    document.querySelectorAll("[data-static-log-section]").forEach(section => {
      const output = section.querySelector("[data-static-log-output]");
      if (!output) return;
      const top = section.querySelector("[data-static-log-top]");
      const bottom = section.querySelector("[data-static-log-bottom]");
      const scroll = position => {
        output.scrollTo({ top: position, behavior: "auto" });
        output.focus({ preventScroll: true });
      };
      const onTop = () => scroll(0);
      const onBottom = () => scroll(output.scrollHeight);
      top?.addEventListener("click", onTop);
      bottom?.addEventListener("click", onBottom);
      cleanups.push(() => {
        top?.removeEventListener("click", onTop);
        bottom?.removeEventListener("click", onBottom);
      });
    });
  }

  function initSecurityDialogs(cleanups) {
    document.querySelectorAll("dialog.security-dialog[open]").forEach(dialog => {
      dialog.removeAttribute("open");
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      const onCancel = event => {
        event.preventDefault();
        const close = dialog.querySelector('a[href^="/monitor/security"]');
        if (close) close.click();
      };
      dialog.addEventListener("cancel", onCancel);
      cleanups.push(() => {
        dialog.removeEventListener("cancel", onCancel);
        if (dialog.open) dialog.close();
      });
    });
  }

  function showConnectionTestDialog(form, message, state, returnFocus) {
    const dialog = document.createElement("dialog");
    dialog.className = "connection-test-dialog";
    dialog.dataset.state = state;
    dialog.setAttribute("aria-labelledby", "connection-test-dialog-title");
    dialog.setAttribute("aria-describedby", "connection-test-dialog-message");
    dialog.innerHTML = '<header><div><p></p><h2></h2></div><button class="icon-button icon-button--quiet" type="button" data-dialog-close><span data-lucide="x" aria-hidden="true"></span></button></header><p class="connection-test-dialog__message"></p><footer><button class="button" type="button" data-dialog-close></button></footer>';
    const title = form.dataset.connectionTitle || "Connection test";
    const successful = state === "success";
    dialog.querySelector("header p").textContent = successful
      ? (form.dataset.connectionSuccess || "Connected")
      : (form.dataset.connectionFailure || "Connection failed");
    dialog.querySelector("h2").id = "connection-test-dialog-title";
    dialog.querySelector("h2").textContent = title;
    dialog.querySelector(".connection-test-dialog__message").id = "connection-test-dialog-message";
    dialog.querySelector(".connection-test-dialog__message").textContent = message;
    dialog.querySelector("footer button").textContent = form.dataset.closeLabel || "Close";
    dialog.querySelector("header button").setAttribute("aria-label", form.dataset.closeLabel || "Close");
    const close = () => dialog.close();
    dialog.querySelectorAll("[data-dialog-close]").forEach(button => button.addEventListener("click", close));
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (returnFocus?.isConnected) returnFocus.focus();
    }, { once: true });
    document.body.append(dialog);
    renderIcons(dialog);
    dialog.showModal();
    dialog.querySelector("footer button")?.focus();
  }

  async function submitConnectionTest(form, submitter) {
    const result = form.querySelector("[data-connection-test-result]");
    if (result) {
      result.classList.add("sr-only");
      result.removeAttribute("data-state");
      result.textContent = "";
    }
    const data = new FormData(form);
    if (submitter?.name) data.set(submitter.name, submitter.value);
    try {
      const response = await fetch(form.action, {
        method: "POST",
        body: data,
        credentials: "same-origin",
        headers: { "Accept": "application/json" },
      });
      const contentType = response.headers.get("content-type") || "";
      const payload = contentType.includes("application/json") ? await response.json() : { message: (await response.text()).trim() };
      const ok = response.ok && (payload.ok === true || payload.OK === true);
      const detail = payload.message || payload.Error || payload.error || "";
      if (!ok) throw new Error(detail || `HTTP ${response.status}`);
      const version = payload.Version ? ` · ${payload.Version}` : "";
      const message = `${form.dataset.connectionSuccess || detail || "Connected"}${version}`;
      if (result) {
        result.dataset.state = "success";
        result.textContent = message;
      }
      showConnectionTestDialog(form, message, "success", submitter);
    } catch (error) {
      const message = error?.message || form.dataset.connectionFailure || words().submitFailed;
      showConnectionTestDialog(form, message, "error", submitter);
    } finally {
      resetSubmit(form);
    }
  }

  function initMySQLDrawers(cleanups) {
    const root = document.querySelector("[data-database-workspace]");
    if (!root) return;
    root.querySelectorAll('form[method="post"]:not([data-connection-test]):not([data-mysql-sql-form])').forEach(form => {
      form.dataset.async = "";
      form.dataset.asyncRefresh = "[data-mysql-instances-region]";
    });
	const sqlForm = root.querySelector("[data-mysql-sql-form]");
	const writeConfirmation = sqlForm?.querySelector("[data-mysql-write-confirm]");
	let sqlModeRequest = 0;
	const syncSQLMode = () => {
	  if (!sqlForm) return;
	  const writable = sqlForm.querySelector('input[name="ui_mode"]:checked')?.value === "write";
	  sqlForm.action = writable ? sqlForm.dataset.writeAction : sqlForm.dataset.readAction;
	  if (writeConfirmation) writeConfirmation.hidden = !writable;
	};
	const setSQLModeBusy = busy => {
	  const mode = sqlForm?.querySelector("[data-mysql-sql-mode]");
	  if (!mode) return;
	  mode.setAttribute("aria-busy", String(busy));
	  mode.querySelectorAll('input[name="ui_mode"]').forEach(input => { input.disabled = busy; });
	};
	const selectReadMode = () => {
	  const read = sqlForm?.querySelector('input[name="ui_mode"][value="read"]');
	  if (read) read.checked = true;
	  syncSQLMode();
	};
	const requestWriteMode = async writeInput => {
	  const sequence = ++sqlModeRequest;
	  selectReadMode();
	  setSQLModeBusy(true);
	  const returnFocus = writeInput;
	  try {
	    const body = new URLSearchParams({ csrf_token: sqlForm.elements.csrf_token?.value || "" });
	    const response = await fetch(sqlForm.dataset.writeAccessAction, {
	      method: "POST", body, credentials: "same-origin",
	      headers: { "Accept": "application/json", "X-ScriptBoard-Step-Up": "dialog" },
	    });
	    if (!response.ok) {
	      const text = await response.text();
	      showServerError({ response, text }, {
	        url: sqlForm.dataset.writeAccessAction, method: "POST", returnFocus,
	        includeClientErrors: true, force: true,
	      });
	      return;
	    }
	    const challenge = await response.json();
	    const verified = await window.ScriptBoardShowStepUp?.(challenge, returnFocus);
	    if (!verified || sequence !== sqlModeRequest || !sqlForm.isConnected) return;
	    writeInput.checked = true;
	    syncSQLMode();
	    requestAnimationFrame(() => writeInput.isConnected && writeInput.focus({ preventScroll: true }));
	  } catch (error) {
	    if (sequence !== sqlModeRequest || !sqlForm?.isConnected) return;
	    showServerError({ response: { status: 0, url: sqlForm.dataset.writeAccessAction }, text: error?.message || words().loadFailed }, {
	      url: sqlForm.dataset.writeAccessAction, method: "POST", returnFocus, force: true,
	    });
	  } finally {
	    if (sequence === sqlModeRequest && sqlForm?.isConnected) setSQLModeBusy(false);
	  }
	};
	const onSQLModeChange = event => {
	  if (!event.target.matches('input[name="ui_mode"]')) return;
	  if (event.target.value === "write") requestWriteMode(event.target);
	  else { ++sqlModeRequest; syncSQLMode(); }
	};
	if (sqlForm) {
	  // SQL 写模式可能要求再次认证，始终通过异步链路在当前页面显示验证弹窗。
	  sqlForm.dataset.async = "";
	  sqlForm.dataset.asyncRefresh = ".database-detail";
	  syncSQLMode();
	  sqlForm.addEventListener("change", onSQLModeChange);
	  cleanups.push(() => { ++sqlModeRequest; });
	}
    const drawers = [...root.querySelectorAll("details.mysql-drawer")];
    const dropDrawer = root.querySelector("[data-mysql-drop-drawer]");
    const clearDrawer = root.querySelector("[data-mysql-clear-drawer]");
    const backupRestoreDrawer = root.querySelector("[data-mysql-backup-restore-drawer]");
    const backupDeleteDrawer = root.querySelector("[data-mysql-backup-delete-drawer]");
    const drawerBackLink = root.querySelector("details.mysql-drawer[open] [data-mysql-drawer-back]");
    const linkedDrawer = drawerBackLink?.closest("details.mysql-drawer");
    const planDeleteDrawer = root.querySelector("[data-mysql-plan-delete-drawer]");
	const querySettingsDrawer = root.querySelector("[data-mysql-query-settings-drawer]");
	const queryTimeout = querySettingsDrawer?.querySelector("[data-mysql-query-timeout]");
	const queryMaxRows = querySettingsDrawer?.querySelector("[data-mysql-query-max-rows]");
	const timeoutSummary = querySettingsDrawer?.querySelector("[data-mysql-timeout-summary]");
	const maxRowsSummary = querySettingsDrawer?.querySelector("[data-mysql-max-rows-summary]");
	let querySettingsSnapshot = null;
	let keepQuerySettingsOnClose = false;
	const captureQuerySettings = () => {
	  querySettingsSnapshot = { timeout: queryTimeout?.value || "", maxRows: queryMaxRows?.value || "" };
	};
	const restoreQuerySettings = () => {
	  if (!querySettingsSnapshot) return;
	  if (queryTimeout) queryTimeout.value = querySettingsSnapshot.timeout;
	  if (queryMaxRows) queryMaxRows.value = querySettingsSnapshot.maxRows;
	};
	const updateQuerySettingsSummary = () => {
	  if (timeoutSummary) timeoutSummary.textContent = `${queryTimeout?.value || ""}s`;
	  if (maxRowsSummary) maxRowsSummary.textContent = queryMaxRows?.value || "";
	};
    let active = null;
    const returnFocus = new WeakMap();

    const close = (drawer, restoreFocus = true, keepQuerySettings = false) => {
      if (!drawer?.open) return;
	  if (drawer === querySettingsDrawer) {
		keepQuerySettingsOnClose = keepQuerySettings;
		// Restore cancelled edits synchronously; the native details toggle event is queued after open changes.
		if (!keepQuerySettings) restoreQuerySettings();
	  }
      drawer.open = false;
      drawer.querySelector(":scope > summary")?.setAttribute("aria-expanded", "false");
      if (active === drawer) active = null;
      // MySQL drawers own the page scroll lock; clear it without retaining stale drawer state.
      document.body.style.overflow = "";
      const trigger = returnFocus.get(drawer);
      if (restoreFocus && trigger) trigger.focus();
      else if (restoreFocus) drawer.querySelector(":scope > summary")?.focus();
      returnFocus.delete(drawer);
    };
    const syncDrawer = drawer => {
      const summary = drawer.querySelector(":scope > summary");
      summary?.setAttribute("aria-expanded", String(drawer.open));
      if (!drawer.open) {
		if (drawer === querySettingsDrawer) {
		  if (!keepQuerySettingsOnClose) restoreQuerySettings();
		  keepQuerySettingsOnClose = false;
		}
        if (active === drawer) {
          active = null;
          document.body.style.overflow = "";
        }
        return;
      }
      drawers.forEach(candidate => { if (candidate !== drawer && candidate.open) close(candidate, false); });
	  if (drawer === querySettingsDrawer) captureQuerySettings();
      active = drawer;
      document.body.style.overflow = "hidden";
      window.setTimeout(() => drawer.querySelector(".mysql-drawer-sheet")?.focus(), 180);
    };
    const onToggle = event => syncDrawer(event.currentTarget);
    const onClick = event => {
	  const querySettingsApply = event.target.closest("[data-mysql-query-settings-apply]");
	  if (querySettingsApply && querySettingsDrawer) {
		event.preventDefault();
		if (!queryTimeout?.reportValidity() || !queryMaxRows?.reportValidity()) return;
		updateQuerySettingsSummary();
		captureQuerySettings();
		close(querySettingsDrawer, true, true);
		return;
	  }
	  const querySettingsCancel = event.target.closest("[data-mysql-query-settings-cancel]");
	  if (querySettingsCancel && querySettingsDrawer) {
		event.preventDefault();
		close(querySettingsDrawer);
		return;
	  }
      const restoreTrigger = event.target.closest("[data-mysql-backup-restore-trigger]");
      if (restoreTrigger && backupRestoreDrawer) {
        event.preventDefault();
        restoreTrigger.closest("details.action-menu")?.removeAttribute("open");
        returnFocus.set(backupRestoreDrawer, restoreTrigger);
        const backupID = restoreTrigger.dataset.backupId || "";
        const database = restoreTrigger.dataset.database || "";
        const form = backupRestoreDrawer.querySelector("[data-mysql-backup-restore-form]");
        const backupName = backupRestoreDrawer.querySelector("[data-mysql-backup-restore-id]");
        const databaseInput = backupRestoreDrawer.querySelector("[data-mysql-backup-restore-database]");
        const confirmation = backupRestoreDrawer.querySelector("[data-mysql-backup-restore-confirmation]");
        if (form) form.action = `/resources/databases/backups/${encodeURIComponent(backupID)}/restore`;
        if (backupName) backupName.textContent = backupID;
        if (databaseInput) databaseInput.value = database;
        if (confirmation) confirmation.value = "";
        backupRestoreDrawer.open = true;
        window.setTimeout(() => databaseInput?.focus(), 190);
        return;
      }
      const deleteTrigger = event.target.closest("[data-mysql-backup-delete-trigger]");
      if (deleteTrigger && backupDeleteDrawer) {
        event.preventDefault();
        deleteTrigger.closest("details.action-menu")?.removeAttribute("open");
        returnFocus.set(backupDeleteDrawer, deleteTrigger);
        const backupID = deleteTrigger.dataset.backupId || "";
        const form = backupDeleteDrawer.querySelector("[data-mysql-backup-delete-form]");
        const backupName = backupDeleteDrawer.querySelector("[data-mysql-backup-delete-id]");
        const confirmation = backupDeleteDrawer.querySelector("[data-mysql-backup-delete-confirmation]");
        if (form) form.action = `/resources/databases/backups/${encodeURIComponent(backupID)}/delete`;
        if (backupName) backupName.textContent = backupID;
        if (confirmation) confirmation.value = "";
        backupDeleteDrawer.open = true;
        window.setTimeout(() => confirmation?.focus(), 190);
        return;
      }
      const planDeleteTrigger = event.target.closest("[data-mysql-plan-delete-trigger]");
      if (planDeleteTrigger && planDeleteDrawer) {
        event.preventDefault();
        const planID = planDeleteTrigger.dataset.planId || "";
        const editLink = root.querySelector(`[data-mysql-plan-edit-link][data-plan-id="${CSS.escape(planID)}"]`);
        if (editLink) returnFocus.set(planDeleteDrawer, editLink);
        const planName = planDeleteTrigger.dataset.planName || "";
        const form = planDeleteDrawer.querySelector("[data-mysql-plan-delete-form]");
        const target = planDeleteDrawer.querySelector("[data-mysql-plan-delete-name]");
        const confirmation = planDeleteDrawer.querySelector("[data-mysql-plan-delete-confirmation]");
        if (form) form.action = `/resources/databases/plans/${encodeURIComponent(planID)}/delete`;
        if (target) target.textContent = planName;
        if (confirmation) confirmation.value = "";
        planDeleteDrawer.open = true;
        window.setTimeout(() => confirmation?.focus(), 190);
        return;
      }
      const dropTrigger = event.target.closest("[data-mysql-drop-trigger]");
      if (dropTrigger && dropDrawer) {
        event.preventDefault();
        dropTrigger.closest("details.action-menu")?.removeAttribute("open");
        returnFocus.set(dropDrawer, dropTrigger);
        const database = dropTrigger.dataset.database || "";
        const databaseInput = dropDrawer.querySelector("[data-mysql-drop-database]");
        const databaseName = dropDrawer.querySelector("[data-mysql-drop-name]");
        const confirmation = dropDrawer.querySelector("[data-mysql-drop-confirmation]");
        if (databaseInput) databaseInput.value = database;
        if (databaseName) databaseName.textContent = database;
        if (confirmation) confirmation.value = "";
        dropDrawer.open = true;
        window.setTimeout(() => confirmation?.focus(), 190);
        return;
      }
      const clearTrigger = event.target.closest("[data-mysql-clear-trigger]");
      if (clearTrigger && clearDrawer) {
        event.preventDefault();
        clearTrigger.closest("details.action-menu")?.removeAttribute("open");
        returnFocus.set(clearDrawer, clearTrigger);
        const database = clearTrigger.dataset.database || "";
        const databaseInput = clearDrawer.querySelector("[data-mysql-clear-database]");
        const databaseName = clearDrawer.querySelector("[data-mysql-clear-name]");
        const confirmation = clearDrawer.querySelector("[data-mysql-clear-confirmation]");
        if (databaseInput) databaseInput.value = database;
        if (databaseName) databaseName.textContent = database;
        if (confirmation) confirmation.value = "";
        clearDrawer.open = true;
        window.setTimeout(() => confirmation?.focus(), 190);
        return;
      }
      const control = event.target.closest("[data-mysql-drawer-close]");
      if (!control) return;
      const drawer = control.closest("details.mysql-drawer");
      if (!drawer) return;
      event.preventDefault();
      close(drawer);
    };
    const onKeydown = event => {
      if (!active?.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (active === linkedDrawer) drawerBackLink.click();
        else close(active);
        return;
      }
      if (event.key !== "Tab") return;
      const sheet = active.querySelector(".mysql-drawer-sheet");
      const focusable = [...sheet.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])")]
        .filter(element => element.getClientRects().length > 0);
      if (!focusable.length) { event.preventDefault(); sheet.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (event.target === first || !sheet.contains(event.target))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
    };

    drawers.forEach(drawer => {
      drawer.querySelector(":scope > summary")?.setAttribute("aria-expanded", String(drawer.open));
      drawer.addEventListener("toggle", onToggle);
    });
    if (linkedDrawer) syncDrawer(linkedDrawer);
    const onSubmit = event => {
      const form = event.target.closest("[data-mysql-batch-backup-form]");
      if (!form || form.querySelector('input[name="databases"]:checked')) return;
      event.preventDefault();
      form.querySelector("[data-async-submit-error]")?.remove();
      const message = document.createElement("p");
      message.className = "async-submit-error";
      message.dataset.asyncSubmitError = "";
      message.setAttribute("role", "alert");
      message.tabIndex = -1;
      message.textContent = form.dataset.selectionRequired || words().submitFailed;
      form.querySelector(".mysql-drawer-body")?.prepend(message);
      message.focus();
    };
    root.addEventListener("submit", onSubmit);
    root.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeydown);
    cleanups.push(() => {
	  sqlForm?.removeEventListener("change", onSQLModeChange);
      drawers.forEach(drawer => drawer.removeEventListener("toggle", onToggle));
      root.removeEventListener("submit", onSubmit);
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeydown);
      document.body.style.overflow = "";
    });
  }

  function initExternalKeyManagers(cleanups) {
    const root = document.querySelector("[data-external-interfaces-page]");
    if (!root) return;
    if (!root.querySelector("details[data-external-key-manager]")) return;
    let active = null;

    const close = (manager, restoreFocus = true) => {
      if (!manager?.open) return;
      manager.open = false;
      manager.querySelector(":scope > summary")?.setAttribute("aria-expanded", "false");
      if (active === manager) active = null;
      document.body.style.overflow = "";
      if (restoreFocus) manager.querySelector(":scope > summary")?.focus();
    };
    const onToggle = event => {
      const manager = event.target.closest?.("details[data-external-key-manager]");
      if (!manager || !root.contains(manager)) return;
      manager.querySelector(":scope > summary")?.setAttribute("aria-expanded", String(manager.open));
      if (!manager.open) {
        if (active === manager) {
          active = null;
          document.body.style.overflow = "";
        }
        return;
      }
      root.querySelectorAll("details[data-external-key-manager][open]").forEach(candidate => { if (candidate !== manager) close(candidate, false); });
      active = manager;
      document.body.style.overflow = "hidden";
      window.setTimeout(() => manager.querySelector(".external-key-manager__sheet")?.focus(), 180);
    };
    const onClick = event => {
      const taskLink = event.target.closest("a[data-task-link]");
      if (taskLink) {
        const manager = taskLink.closest("details[data-external-key-manager]");
        if (manager) {
          event.preventDefault();
          event.stopPropagation();
          const returnFocus = manager.querySelector(":scope > summary");
          const destination = taskLink.href;
          close(manager, false);
          openTask(destination, true, returnFocus);
        }
        return;
      }
      const control = event.target.closest("[data-external-key-manager-close]");
      if (!control) return;
      const manager = control.closest("details[data-external-key-manager]");
      if (!manager) return;
      event.preventDefault();
      close(manager);
    };
    const onKeydown = event => {
      if (active && !active.isConnected) active = root.querySelector("details[data-external-key-manager][open]");
      if (!active?.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close(active);
        return;
      }
      if (event.key !== "Tab") return;
      const sheet = active.querySelector(".external-key-manager__sheet");
      const focusable = [...sheet.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),[tabindex]:not([tabindex='-1'])")]
        .filter(element => element.getClientRects().length > 0);
      if (!focusable.length) { event.preventDefault(); sheet.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (event.target === first || !sheet.contains(event.target))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
    };

    root.querySelectorAll("details[data-external-key-manager]").forEach(manager => {
      manager.querySelector(":scope > summary")?.setAttribute("aria-expanded", String(manager.open));
    });
    root.addEventListener("toggle", onToggle, true);
    root.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeydown);
    cleanups.push(() => {
      root.removeEventListener("toggle", onToggle, true);
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeydown);
      document.body.style.overflow = "";
    });
  }

  function initDetailsDrawers(cleanups, { rootSelector, drawerSelector, closeSelector, sheetSelector }) {
    const root = document.querySelector(rootSelector);
    if (!root) return;
    const drawers = [...root.querySelectorAll(drawerSelector)];
    if (!drawers.length) return;
    let active = null;

    const close = (drawer, restoreFocus = true) => {
      if (!drawer?.open) return;
      drawer.open = false;
      drawer.querySelector(":scope > summary")?.setAttribute("aria-expanded", "false");
      if (active === drawer) active = null;
      document.body.style.overflow = "";
      if (restoreFocus) drawer.querySelector(":scope > summary")?.focus();
    };
    const onToggle = event => {
      const drawer = event.currentTarget;
      const summary = drawer.querySelector(":scope > summary");
      if (drawer.open && summary?.getAttribute("aria-disabled") === "true") {
        drawer.open = false;
        return;
      }
      summary?.setAttribute("aria-expanded", String(drawer.open));
      if (!drawer.open) {
        if (active === drawer) {
          active = null;
          document.body.style.overflow = "";
        }
        return;
      }
      drawers.forEach(candidate => { if (candidate !== drawer && candidate.open) close(candidate, false); });
      active = drawer;
      document.body.style.overflow = "hidden";
      window.setTimeout(() => drawer.querySelector(sheetSelector)?.focus(), 180);
    };
    const onClick = event => {
      const control = event.target.closest(closeSelector);
      if (!control) return;
      const drawer = control.closest(drawerSelector);
      if (!drawer) return;
      event.preventDefault();
      close(drawer);
    };
    const onKeydown = event => {
      if (!active?.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close(active);
        return;
      }
      if (event.key !== "Tab") return;
      const sheet = active.querySelector(sheetSelector);
      const focusable = [...sheet.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),[tabindex]:not([tabindex='-1'])")]
        .filter(element => element.getClientRects().length > 0);
      if (!focusable.length) { event.preventDefault(); sheet.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (event.target === first || !sheet.contains(event.target))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
    };

    drawers.forEach(drawer => {
      drawer.querySelector(":scope > summary")?.setAttribute("aria-expanded", String(drawer.open));
      drawer.addEventListener("toggle", onToggle);
    });
    root.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeydown);
    cleanups.push(() => {
      drawers.forEach(drawer => drawer.removeEventListener("toggle", onToggle));
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeydown);
      document.body.style.overflow = "";
    });
  }

  function initStateBackupDrawers(cleanups) {
    initDetailsDrawers(cleanups, {
      rootSelector: "[data-state-backups-page]",
      drawerSelector: "details[data-state-backup-drawer]",
      closeSelector: "[data-state-backup-drawer-close]",
      sheetSelector: ".state-backup-drawer__sheet",
    });
  }

  function initTrashCleanupDrawer(cleanups) {
    initDetailsDrawers(cleanups, {
      rootSelector: "[data-trash-page]",
      drawerSelector: "details[data-trash-cleanup-drawer]",
      closeSelector: "[data-trash-cleanup-drawer-close]",
      sheetSelector: ".trash-cleanup-drawer__sheet",
    });
  }

  function initSecurityBanDrawer(cleanups) {
    const root = document.querySelector("[data-security-page]");
    const host = document.querySelector("[data-security-ban-drawer]");
    const drawer = host?.querySelector(".security-ban-drawer");
    const closeLink = drawer?.querySelector("[data-security-ban-drawer-close]");
    const content = drawer?.querySelector("[data-security-ban-drawer-content]");
    const pagination = drawer?.querySelector("[data-security-ban-pagination]");
    const loadingTemplate = drawer?.querySelector("[data-security-ban-loading-template]");
    const errorTemplate = drawer?.querySelector("[data-security-ban-error-template]");
    if (!root || !host || !drawer || !closeLink || !content || !pagination || !loadingTemplate || !errorTemplate) return;
    let closing = false;
    let closeTimer = null;
    let focusTimer = null;
    let opener = null;
    let requestController = null;
    let requestID = 0;
    let lastURL = "";

    const replaceWithTemplate = template => {
      content.replaceChildren(document.importNode(template.content, true));
      renderIcons(content);
    };
    const showLoading = () => {
      drawer.setAttribute("aria-busy", "true");
      pagination.hidden = true;
      replaceWithTemplate(loadingTemplate);
    };
    const showError = error => {
      drawer.removeAttribute("aria-busy");
      pagination.hidden = true;
      replaceWithTemplate(errorTemplate);
      const detail = content.querySelector("[data-security-ban-error-detail]");
      if (detail) detail.textContent = error?.message || "";
    };
    const load = async url => {
      requestController?.abort();
      requestController = new AbortController();
      const controller = requestController;
      const currentRequest = ++requestID;
      lastURL = url;
      showLoading();
      try {
        const result = await fetchDocument(url, { cache: "no-store", signal: controller.signal });
        if (!result.response.ok) throw new Error(`HTTP ${result.response.status}`);
        const sourceDrawer = result.document?.querySelector("[data-security-ban-drawer]");
        const sourceContent = sourceDrawer?.querySelector("[data-security-ban-drawer-content]");
        const sourcePagination = sourceDrawer?.querySelector("[data-security-ban-pagination]");
        if (!sourceContent || !sourcePagination) throw new Error("Ban details were not present in the response.");
        if (currentRequest !== requestID || controller.signal.aborted) return;
        content.replaceChildren(...Array.from(sourceContent.childNodes, node => document.importNode(node, true)));
        pagination.replaceChildren(...Array.from(sourcePagination.childNodes, node => document.importNode(node, true)));
        pagination.className = sourcePagination.className;
        pagination.hidden = sourcePagination.hidden;
        drawer.removeAttribute("aria-busy");
        renderIcons(host);
        localizeTimes(host);
      } catch (error) {
        if (error?.name !== "AbortError" && currentRequest === requestID) showError(error);
      } finally {
        if (requestController === controller) requestController = null;
      }
    };
    const focusClose = () => {
      if (focusTimer) window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => closeLink.focus(), 180);
    };
    const open = trigger => {
      opener = trigger;
      closing = false;
      host.classList.add("is-open");
      host.setAttribute("aria-hidden", "false");
      document.body.style.overflow = "hidden";
      focusClose();
      load(trigger.href);
    };

    const close = event => {
      event?.preventDefault();
      if (closing || !host.classList.contains("is-open")) return;
      closing = true;
      requestController?.abort();
      requestController = null;
      requestID++;
      const destination = new URL(closeLink.href, location.href);
      host.classList.remove("is-open");
      host.setAttribute("aria-hidden", "true");
      document.body.style.overflow = "";
      const delay = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180;
      closeTimer = window.setTimeout(() => {
        if (new URL(location.href).searchParams.has("bans")) {
          history.replaceState({ pjax: true }, "", destination.href);
          updateShellLocation(destination.href);
        }
        showLoading();
        opener?.focus();
        opener = null;
        closing = false;
      }, delay);
    };
    const onClick = event => {
      const trigger = event.target.closest("[data-security-ban-drawer-trigger]");
      if (trigger && root.contains(trigger)) {
        event.preventDefault();
        if (host.classList.contains("is-open")) load(trigger.href);
        else open(trigger);
        return;
      }
      if (event.target.closest("[data-security-ban-drawer-close]")) {
        close(event);
        return;
      }
      if (event.target.closest("[data-security-ban-retry]") && lastURL) load(lastURL);
    };
    const onKeydown = event => {
      if (event.key === "Escape") {
        close(event);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(drawer.querySelectorAll("button:not([disabled]),a[href],[tabindex]:not([tabindex='-1'])"))
        .filter(element => !element.hidden && element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        drawer.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (event.target === first || !drawer.contains(event.target))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && event.target === last) {
        event.preventDefault();
        first.focus();
      }
    };
    if (host.classList.contains("is-open")) {
      document.body.style.overflow = "hidden";
      focusClose();
    }
    root.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeydown);
    cleanups.push(() => {
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeydown);
      requestController?.abort();
      if (closeTimer) window.clearTimeout(closeTimer);
      if (focusTimer) window.clearTimeout(focusTimer);
      document.body.style.overflow = "";
    });
  }

  function initUpdateSourceDrawer(cleanups) {
    const root = document.querySelector("[data-updates-page]");
    const host = root?.querySelector("[data-update-source-drawer]");
    const drawer = host?.querySelector(".update-source-drawer");
    if (!root || !host || !drawer) return;
    let opener = null;
    let focusTimer = 0;
    const focusTarget = () => drawer.querySelector("input[name='source_id']:checked:enabled") || drawer;
    const clearFocusTimer = () => {
      if (focusTimer) window.clearTimeout(focusTimer);
      focusTimer = 0;
    };
    const scheduleFocus = (callback, delay) => {
      clearFocusTimer();
      focusTimer = window.setTimeout(() => {
        focusTimer = 0;
        callback();
      }, delay);
    };
    const open = event => {
      event?.preventDefault();
      opener = event?.target?.closest("[data-update-source-open]") || document.activeElement;
      host.classList.add("is-open");
      host.setAttribute("aria-hidden", "false");
      document.body.classList.add("has-update-source-drawer");
      scheduleFocus(() => focusTarget()?.focus(), 180);
    };
    const close = event => {
      event?.preventDefault();
      if (!host.classList.contains("is-open")) return;
      host.classList.remove("is-open");
      host.setAttribute("aria-hidden", "true");
      document.body.classList.remove("has-update-source-drawer");
      if (new URL(location.href).searchParams.get("sources") === "1") {
        history.replaceState(history.state, "", "/settings/updates");
      }
      const restore = opener;
      scheduleFocus(() => restore?.focus(), 200);
    };
    const onClick = event => {
      // A fast submit can happen before the drawer's delayed initial focus.
      // Cancel that stale task so it cannot steal focus back from a later
      // server-error dialog or from the control the user actually selected.
      if (drawer.contains(event.target)) clearFocusTimer();
      if (event.target.closest("[data-update-source-open]")) {
        open(event);
      } else if (event.target.closest("[data-update-source-close]")) {
        close(event);
      }
    };
    const onKeydown = event => {
      if (!host.classList.contains("is-open")) return;
      clearFocusTimer();
      if (event.key === "Escape") {
        close(event);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [...drawer.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex='-1'])")]
        .filter(element => !element.hidden && element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        drawer.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (event.target === first || !drawer.contains(event.target))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && event.target === last) {
        event.preventDefault();
        first.focus();
      }
    };
    if (host.classList.contains("is-open")) {
      document.body.classList.add("has-update-source-drawer");
      scheduleFocus(() => focusTarget()?.focus(), 0);
    }
    root.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeydown);
    cleanups.push(() => {
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeydown);
      document.body.classList.remove("has-update-source-drawer");
      clearFocusTimer();
    });
  }

  const containerDetailCopy = {
    "zh-CN": {
      loading: "正在读取容器详情…", loadFailed: "无法读取容器详情", runtime: "运行信息", versions: "版本记录", noVersions: "暂无版本记录",
      network: "网络与端口", storage: "挂载", processes: "关联进程", noPorts: "未发布宿主端口", noMounts: "没有可读取的挂载", noProcesses: "当前没有可读取的进程",
      start: "启动", stop: "停止", restart: "重启", logs: "查看日志", confirm: action => `确认${action}容器？`, samples: "资源趋势",
      internalOnly: "仅容器内部", readOnly: "只读", readWrite: "读写",
      facts: { containerId: "容器 ID", image: "镜像", health: "健康状态", restartPolicy: "重启策略", restartCount: "重启次数", networkMode: "网络模式", memory: "内存", cpu: "CPU", processes: "进程" }
    },
    "en-US": {
      loading: "Loading container details…", loadFailed: "Container details unavailable", runtime: "Runtime", versions: "Versions", noVersions: "No version records",
      network: "Network and ports", storage: "Mounts", processes: "Related processes", noPorts: "No host ports are published", noMounts: "No readable mounts", noProcesses: "No readable processes right now",
      start: "Start", stop: "Stop", restart: "Restart", logs: "View logs", confirm: action => `${action} this container?`, samples: "Resource trend",
      internalOnly: "Container only", readOnly: "Read only", readWrite: "Read/write",
      facts: { containerId: "Container ID", image: "Image", health: "Health", restartPolicy: "Restart policy", restartCount: "Restart count", networkMode: "Network mode", memory: "Memory", cpu: "CPU", processes: "Processes" }
    }
  };

  function containerWords() { return containerDetailCopy[locale()]; }

  function containerBytes(value) {
    let amount = Number(value) || 0;
    if (amount < 1024) return `${amount} B`;
    const units = ["KiB", "MiB", "GiB", "TiB"];
    let index = 0;
    amount /= 1024;
    while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
    return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
  }

  function renderContainerDetails(payload, trigger, root) {
    const words = containerWords();
    const application = payload?.application || {};
    const runtime = payload?.runtime || {};
    const docker = runtime?.docker || {};
    const versions = Array.isArray(payload?.versions) ? payload.versions : [];
    const ports = Array.isArray(docker.ports) ? docker.ports : [];
    const mounts = Array.isArray(docker.mounts) ? docker.mounts : [];
    const processes = Array.isArray(docker.relatedProcesses) ? docker.relatedProcesses : [];
    const nameKey = decodeURIComponent(new URL(trigger.dataset.containerDetailUrl, location.href).pathname.split("/").at(-2) || "");
    const state = trigger.dataset.containerState || "stopped";
    const returnTo = root.dataset.containerReturnTo || "/monitor/containers";
    const csrf = root.dataset.csrfToken || "";
    const actionForm = (action, label, danger = false) => `<form method="post" action="/monitor/containers/${encodeURIComponent(nameKey)}/operate" data-container-operation><input type="hidden" name="csrf_token" value="${escapeMarkup(csrf)}"><input type="hidden" name="action" value="${action}"><input type="hidden" name="return_to" value="${escapeMarkup(returnTo)}"><button class="button button--compact${danger ? " button--danger" : ""}" type="submit"><span data-lucide="${action === "start" ? "play" : action === "stop" ? "square" : "rotate-cw"}" aria-hidden="true"></span>${escapeMarkup(label)}</button></form>`;
    const canManage = root.dataset.containerCanManage === "true";
    const actions = canManage
      ? (state === "stopped" || state === "missing" ? actionForm("start", words.start) : actionForm("restart", words.restart) + actionForm("stop", words.stop, true))
      : "";
    const logLink = trigger.dataset.containerApplicationId
      ? `<a class="button button--compact" href="/monitor/applications/${encodeURIComponent(trigger.dataset.containerApplicationId)}/logs"><span data-lucide="scroll-text" aria-hidden="true"></span>${escapeMarkup(words.logs)}</a>`
      : "";
    const facts = [
      [words.facts.containerId, docker.containerId || "—"], [words.facts.image, docker.image || application.technical || trigger.dataset.containerImage || "—"],
      [words.facts.health, docker.health || "—"], [words.facts.restartPolicy, docker.restartPolicy || "—"], [words.facts.restartCount, docker.restartCount ?? "—"],
      [words.facts.networkMode, docker.networkMode || "—"], [words.facts.memory, containerBytes(application.memoryBytes || 0)],
      [words.facts.cpu, application.rateAvailable ? `${Number(application.cpuPercent || 0).toFixed(1)}%` : "—"], [words.facts.processes, application.processCount ?? processes.length]
    ].map(([label, value]) => `<div><dt>${escapeMarkup(label)}</dt><dd>${escapeMarkup(value)}</dd></div>`).join("");
    const versionRows = versions.length ? versions.map(version => `<div><strong>${escapeMarkup(version.image || "—")}</strong><span>${escapeMarkup(new Date(version.observedAt).toLocaleString())} · ${escapeMarkup(version.containerId || "—")}</span></div>`).join("") : `<div class="container-detail-empty">${escapeMarkup(words.noVersions)}</div>`;
    const portRows = ports.length ? ports.map(port => `<div><strong>${escapeMarkup(`${port.containerPort}/${port.protocol}`)}</strong><span>${escapeMarkup(port.hostPort ? `${port.hostAddress || "0.0.0.0"}:${port.hostPort}` : words.internalOnly)}</span></div>`).join("") : `<div class="container-detail-empty">${escapeMarkup(words.noPorts)}</div>`;
    const mountRows = mounts.length ? mounts.map(mount => `<div><strong>${escapeMarkup(mount.destination || "—")}</strong><span>${escapeMarkup(`${mount.source || mount.type || "—"} · ${mount.readOnly ? words.readOnly : words.readWrite}`)}</span></div>`).join("") : `<div class="container-detail-empty">${escapeMarkup(words.noMounts)}</div>`;
    const processRows = processes.length ? processes.map(process => `<div><strong>${escapeMarkup(process.name || process.commandLine || "—")}</strong><span>PID ${escapeMarkup(process.pid ?? "—")} · ${escapeMarkup(process.user || "—")}</span></div>`).join("") : `<div class="container-detail-empty">${escapeMarkup(words.noProcesses)}</div>`;
    return `<div class="container-detail-actions">${actions}${logLink}</div>
      <section class="container-detail-section"><h3>${escapeMarkup(words.runtime)}</h3><dl class="container-detail-facts">${facts}</dl></section>
      <section class="container-detail-section"><h3>${escapeMarkup(words.samples)}</h3>${renderApplicationHistory(payload)}</section>
      <section class="container-detail-section"><h3>${escapeMarkup(words.versions)}</h3><div class="container-detail-list">${versionRows}</div></section>
      <section class="container-detail-section"><h3>${escapeMarkup(words.network)}</h3><div class="container-detail-list">${portRows}</div></section>
      <section class="container-detail-section"><h3>${escapeMarkup(words.storage)}</h3><div class="container-detail-list">${mountRows}</div></section>
      <section class="container-detail-section"><h3>${escapeMarkup(words.processes)}</h3><div class="container-detail-list">${processRows}</div></section>`;
  }

  function setupMonitorRefresh(root, refresh, cleanups, cancelRefresh) {
    const control = root.querySelector("[data-monitor-refresh]");
    if (!control) return;
    const label = control.closest("[data-monitor-refresh-control]")?.querySelector("span");
    const state = { enabled: control.getAttribute("aria-checked") === "true", pending: false, timer: null, seconds: 5, failed: false };
    const renderState = () => {
      control.setAttribute("aria-checked", String(state.enabled));
      control.setAttribute("aria-label", state.enabled ? control.dataset.pauseLabel : control.dataset.startLabel);
      if (!label) return;
      const strong = label.querySelector("strong");
      const small = label.querySelector("small");
      if (strong) strong.textContent = state.enabled ? control.dataset.enabledLabel : control.dataset.disabledLabel;
      if (small) {
        if (state.failed) small.textContent = root.dataset.refreshUnavailable || control.dataset.disabledDescription;
        else if (state.enabled) small.textContent = `${control.dataset.enabledDescription} · ${state.seconds}s`;
        else small.textContent = control.dataset.disabledDescription;
      }
    };
    const runRefresh = async () => {
      if (!state.enabled || state.pending) return;
      state.pending = true;
      try {
        await refresh();
        state.failed = false;
        state.seconds = 5;
      } catch (error) {
        if (error?.name !== "AbortError") {
          state.failed = true;
          console.debug("Monitor snapshot update unavailable");
        }
      } finally {
        state.pending = false;
        renderState();
      }
    };
    const schedule = () => {
      if (state.timer) window.clearInterval(state.timer);
      state.seconds = 5;
      state.timer = state.enabled ? window.setInterval(() => {
        state.seconds -= 1;
        if (state.seconds <= 0) {
          state.seconds = 5;
          runRefresh();
        }
        renderState();
      }, 1000) : null;
    };
    const onToggle = () => {
      state.enabled = !state.enabled;
      state.failed = false;
      if (!state.enabled) cancelRefresh?.();
      renderState();
      schedule();
      if (state.enabled) runRefresh();
    };
    control.addEventListener("click", onToggle);
    renderState();
    schedule();
    cleanups.push(() => {
      control.removeEventListener("click", onToggle);
      if (state.timer) window.clearInterval(state.timer);
    });
  }

  function initContainers(cleanups) {
    const root = document.querySelector("[data-container-page]");
    if (!root) return;
    const drawer = root.querySelector("[data-container-drawer]");
    const body = drawer?.querySelector("[data-container-drawer-body]");
    const title = drawer?.querySelector("[data-container-drawer-title]");
    const meta = drawer?.querySelector("[data-container-drawer-meta]");
    let snapshotController = null;
    const replaceSnapshot = async (destination, options = {}) => {
      snapshotController?.abort(); snapshotController = new AbortController();
      const scrollX = window.scrollX, scrollY = window.scrollY;
      root.setAttribute("aria-busy", "true");
      try {
        const { response, document: page } = await fetchDocument(destination, { cache: "no-store", signal: snapshotController.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const incoming = page?.querySelector("[data-container-page]");
        if (!incoming) throw new Error("Container snapshot was not present in the response.");
        for (const selector of [".container-fact-strip", "[data-container-alert-slot]", "[data-container-pin-list]", "[data-container-status-tabs]", ".container-toolbar", ".container-result-summary", "[data-container-table-shell]"]) {
          const current = root.querySelector(selector), next = incoming.querySelector(selector);
          if (current && next) current.replaceWith(next);
        }
        const sourceTime = incoming.querySelector("[data-monitor-refresh-time]");
        const currentTime = root.querySelector("[data-monitor-refresh-time]");
        if (sourceTime && currentTime) {
          currentTime.dateTime = sourceTime.dateTime;
          currentTime.textContent = sourceTime.textContent;
        }
        root.dataset.containerReturnTo = incoming.dataset.containerReturnTo || "/monitor/containers";
        if (options.pushHistory !== false) history.pushState({ containerMonitor: true }, "", destination);
        renderIcons(root); localizeTimes(root); window.requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
      } catch (error) { if (error?.name !== "AbortError") console.error(error); throw error; }
      finally { root.removeAttribute("aria-busy"); }
    };
    setupMonitorRefresh(root, () => replaceSnapshot(location.href, { pushHistory: false }), cleanups, () => snapshotController?.abort());
    const openDetail = async trigger => {
      if (!drawer || !body) return;
      title.textContent = trigger.dataset.containerName || "Container"; meta.textContent = trigger.dataset.containerImage || "";
      body.innerHTML = `<div class="container-drawer__loading"><span data-lucide="loader-circle" aria-hidden="true"></span>${escapeMarkup(containerWords().loading)}</div>`;
      renderIcons(body); if (!drawer.open) drawer.showModal();
      try {
        const response = await fetch(trigger.dataset.containerDetailUrl, { headers: { Accept: "application/json" }, cache: "no-store" });
        if (!response.ok) throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
        const payload = await response.json();
        title.textContent = payload?.application?.name || title.textContent;
        meta.textContent = [payload?.application?.technical, trigger.dataset.containerState].filter(Boolean).join(" · ");
        body.innerHTML = renderContainerDetails(payload, trigger, root); renderIcons(body);
      } catch (error) { body.innerHTML = `<div class="container-detail-empty" role="alert">${escapeMarkup(error?.message || containerWords().loadFailed)}</div>`; }
    };
    const onClick = event => {
      const snapshotLink = event.target.closest("[data-container-status-link],.container-sort-link");
      if (snapshotLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); replaceSnapshot(snapshotLink.href, { pushHistory: true }).catch(() => {}); return; }
      const detail = event.target.closest("[data-container-detail-url]");
      if (detail) { event.preventDefault(); openDetail(detail); return; }
      if (event.target.closest("[data-container-drawer-close]")) drawer?.close();
    };
    const onSubmit = event => {
      const form = event.target.closest("form[data-container-operation]");
      if (!form || form.elements.confirmed?.value === "yes") return;
      const action = form.elements.action?.value || "", label = containerWords()[action] || action;
      form.dataset.confirm = containerWords().confirm(label);
    };
    const onDrawerClick = event => { if (event.target === drawer) drawer.close(); };
    root.addEventListener("click", onClick); root.addEventListener("submit", onSubmit); drawer?.addEventListener("click", onDrawerClick);
    cleanups.push(() => { snapshotController?.abort(); root.removeEventListener("click", onClick); root.removeEventListener("submit", onSubmit); drawer?.removeEventListener("click", onDrawerClick); if (drawer?.open) drawer.close(); });
  }

  const kubernetesDetailCopy = {
    "zh-CN": {
      loading: "正在读取工作负载…", loadFailed: "无法读取工作负载详情", confirm: "确认执行此操作？",
      runtime: "运行状态", pods: "Pods", events: "事件", versions: "版本记录", logs: "日志",
      redeploy: "滚动重部署", scaleDown: "减少 1 个副本", scaleUp: "增加 1 个副本", runNow: "立即运行",
      confirmRedeploy: "确认触发这个工作负载的滚动重部署？", confirmScaleDown: "确认将副本数减少 1？", confirmScaleUp: "确认将副本数增加 1？", confirmRun: "确认立即从这个 CronJob 创建一次 Job？",
      noPods: "暂无 Pod", noEvents: "暂无事件", noVersions: "暂无版本记录", noLogs: "暂无日志",
      testing: "正在测试连接…", connected: "连接成功", testFailed: "连接测试失败",
      restartCount: value => `${value} 次重启`,
      states: { ready: "就绪", progressing: "变更中", degraded: "需查看", missing: "未发现" },
      facts: { status: "状态", ready: "就绪", restarts: "重启", cpu: "CPU", memory: "内存", node: "节点" }
    },
    "en-US": {
      loading: "Loading workload…", loadFailed: "Workload details unavailable", confirm: "Run this operation?",
      runtime: "Runtime", pods: "Pods", events: "Events", versions: "Versions", logs: "Logs",
      redeploy: "Rolling redeploy", scaleDown: "Scale down by 1", scaleUp: "Scale up by 1", runNow: "Run now",
      confirmRedeploy: "Trigger a rolling redeploy for this workload?", confirmScaleDown: "Scale this workload down by one replica?", confirmScaleUp: "Scale this workload up by one replica?", confirmRun: "Create a Job from this CronJob now?",
      noPods: "No Pods", noEvents: "No events", noVersions: "No version records", noLogs: "No logs",
      testing: "Testing connection…", connected: "Connected", testFailed: "Connection test failed",
      restartCount: value => `${value} restarts`,
      states: { ready: "Ready", progressing: "Progressing", degraded: "Needs attention", missing: "Missing" },
      facts: { status: "Status", ready: "Ready", restarts: "Restarts", cpu: "CPU", memory: "Memory", node: "Node" }
    }
  };

  function kubernetesWords() { return kubernetesDetailCopy[locale()]; }

  function renderKubernetesDetail(payload, trigger, root) {
    const words = kubernetesWords();
    const kubernetesBytes = value => {
      const bytes = Number(value) || 0;
      if (bytes < 1024) return `${bytes} B`;
      const units = ["KiB", "MiB", "GiB", "TiB"];
      let amount = bytes / 1024;
      let index = 0;
      while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
      return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
    };
    const kubernetesTime = value => {
      if (!value) return "—";
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
    };
    const workload = payload?.Workload || {};
    const pods = Array.isArray(payload?.Pods) ? payload.Pods : [];
    const events = Array.isArray(payload?.Events) ? payload.Events : [];
    const versions = Array.isArray(payload?.Versions) ? payload.Versions : [];
    const operationURL = new URL(trigger.dataset.kubernetesDetailUrl, location.href).pathname.replace(/\/details$/, "/operate");
    const returnTo = `${location.pathname}${location.search}`;
    const actionForm = (operation, label, confirmation, replicas) => `<form method="post" action="${escapeMarkup(operationURL)}" data-kubernetes-confirm="${escapeMarkup(confirmation)}"><input type="hidden" name="csrf_token" value="${escapeMarkup(root.dataset.csrfToken || "")}"><input type="hidden" name="operation" value="${escapeMarkup(operation)}">${replicas === undefined ? "" : `<input type="hidden" name="replicas" value="${escapeMarkup(replicas)}">`}<input type="hidden" name="return_to" value="${escapeMarkup(returnTo)}"><button class="button button--compact" type="submit"><span data-lucide="${operation === "redeploy" ? "rotate-cw" : operation === "run_cron" ? "play" : replicas < Number(workload.Desired || 0) ? "minus" : "plus"}" aria-hidden="true"></span>${escapeMarkup(label)}</button></form>`;
    const canOperate = root.dataset.kubernetesCanManage === "true" && root.dataset.kubernetesMode === "limited";
    let actions = "";
    if (canOperate && workload.Kind !== "CronJob" && root.dataset.kubernetesCanRedeploy === "true") actions += actionForm("redeploy", words.redeploy, words.confirmRedeploy);
    if (canOperate && ["Deployment", "StatefulSet"].includes(workload.Kind) && root.dataset.kubernetesCanScale === "true") {
      if (Number(workload.Desired || 0) > 0) actions += actionForm("scale", words.scaleDown, words.confirmScaleDown, Number(workload.Desired) - 1);
      actions += actionForm("scale", words.scaleUp, words.confirmScaleUp, Number(workload.Desired || 0) + 1);
    }
    if (canOperate && workload.Kind === "CronJob" && root.dataset.kubernetesCanRunCron === "true") actions += actionForm("run_cron", words.runNow, words.confirmRun);
    if (root.dataset.kubernetesCanLogs === "true") {
      const logURL = new URL(trigger.dataset.kubernetesDetailUrl, location.href).pathname.replace(/\/details$/, "/logs");
      const logLabel = locale() === "zh-CN" ? "\u67e5\u770b\u65e5\u5fd7" : "View logs";
      actions += `<a class="button button--compact" href="${escapeMarkup(logURL)}"><span data-lucide="scroll-text" aria-hidden="true"></span>${escapeMarkup(logLabel)}</a>`;
    }
    const facts = [
      [words.facts.status, words.states[workload.Status] || workload.StatusLabel || workload.Status || "—"],
      [words.facts.ready, `${workload.Ready ?? 0} / ${workload.Desired ?? 0}`],
      [words.facts.restarts, workload.Restarts ?? 0],
      [words.facts.cpu, `${workload.CPUMillicores ?? 0}m`],
      [words.facts.memory, kubernetesBytes(workload.MemoryBytes || 0)],
      [words.facts.node, workload.Nodes || "—"]
    ].map(([label, value]) => `<div><dt>${escapeMarkup(label)}</dt><dd>${escapeMarkup(value)}</dd></div>`).join("");
    const rows = (items, render, empty) => items.length
      ? items.map(render).join("")
      : `<div class="kubernetes-detail-empty">${escapeMarkup(empty)}</div>`;
    const podRows = rows(pods, pod => `<div><strong>${escapeMarkup(pod.Name)}</strong><span>${escapeMarkup(pod.Phase)} · ${escapeMarkup(pod.Ready)} · ${escapeMarkup(pod.Node || "—")} · ${escapeMarkup(words.restartCount(pod.Restarts || 0))}</span></div>`, words.noPods);
    const eventRows = rows(events.slice(0, 20), event => `<div><strong>${escapeMarkup(event.Reason || event.Type)}</strong><span>${escapeMarkup(event.Message)}</span></div>`, words.noEvents);
    const versionRows = rows(versions.slice(0, 20), version => `<div><strong>${escapeMarkup(version.Image || "—")}</strong><span>${escapeMarkup(kubernetesTime(version.ObservedAt))} · ${escapeMarkup(version.Revision || "—")}</span></div>`, words.noVersions);
    return `${actions ? `<div class="kubernetes-detail-actions">${actions}</div>` : ""}
      <section class="kubernetes-detail-section"><h3>${escapeMarkup(words.runtime)}</h3><dl class="kubernetes-detail-facts">${facts}</dl></section>
      <section class="kubernetes-detail-section"><h3>${escapeMarkup(words.pods)}</h3><div class="kubernetes-detail-list">${podRows}</div></section>
      <section class="kubernetes-detail-section"><h3>${escapeMarkup(words.events)}</h3><div class="kubernetes-detail-list">${eventRows}</div></section>
      <section class="kubernetes-detail-section"><h3>${escapeMarkup(words.versions)}</h3><div class="kubernetes-detail-list">${versionRows}</div></section>`;
  }

  function setupKubernetesColumns(root, cleanups) {
    const key = "scriptboard.kubernetes.columns.v1";
    const narrow = window.matchMedia("(max-width: 800px)");
    let saved = null;
    const wideColumns = ["name", "namespace", "status", "ready", "node", "cpu", "memory", "restarts"];
    if (!root.querySelector("[data-kubernetes-workbench]")) wideColumns.push("image", "started");
    try { const value = JSON.parse(localStorage.getItem(key)); if (Array.isArray(value)) saved = value.filter(item => typeof item === "string"); } catch {}
    const apply = () => {
      const visible = new Set(saved || (narrow.matches ? ["name", "status", "ready"] : wideColumns));
      visible.add("name"); visible.add("actions");
      root.querySelectorAll("[data-kubernetes-column]").forEach(cell => { cell.hidden = !visible.has(cell.dataset.kubernetesColumn); });
      root.querySelectorAll("[data-kubernetes-column-toggle]").forEach(input => { input.checked = visible.has(input.dataset.kubernetesColumnToggle); });
      const empty = root.querySelector(".kubernetes-table-empty");
      if (empty) empty.colSpan = root.querySelectorAll("th[data-kubernetes-column]:not([hidden])").length;
      const picker = root.querySelector("[data-kubernetes-columns]");
      if (picker) picker.hidden = false;
    };
    const persist = () => { try { if (saved) localStorage.setItem(key, JSON.stringify(saved)); else localStorage.removeItem(key); } catch {} apply(); };
    const change = event => {
      if (!event.target.matches("[data-kubernetes-column-toggle]")) return;
      saved = Array.from(root.querySelectorAll("[data-kubernetes-column-toggle]:checked"), input => input.dataset.kubernetesColumnToggle);
      persist();
    };
    const click = event => { if (event.target.closest("[data-kubernetes-columns-reset]")) { saved = null; persist(); } };
    const escape = event => { if (event.key === "Escape") { const picker = root.querySelector("[data-kubernetes-columns][open]"); if (picker) { picker.open = false; picker.querySelector("summary").focus(); } } };
    root.addEventListener("change", change); root.addEventListener("click", click); root.addEventListener("keydown", escape);
    narrow.addEventListener("change", apply);
    cleanups.push(() => { root.removeEventListener("change", change); root.removeEventListener("click", click); root.removeEventListener("keydown", escape); narrow.removeEventListener("change", apply); });
    apply();
    return apply;
  }

  function initKubernetes(cleanups) {
    const root = document.querySelector("[data-kubernetes-page]");
    if (!root) return;
    const applyColumns = setupKubernetesColumns(root, cleanups);
    const drawer = root.querySelector("[data-kubernetes-drawer]");
    const body = drawer?.querySelector("[data-kubernetes-drawer-body]");
    const title = drawer?.querySelector("[data-kubernetes-drawer-title]");
    const meta = drawer?.querySelector("[data-kubernetes-drawer-meta]");
    const local = root.querySelector("[data-kubernetes-local]");
    const importDrawer = local?.querySelector("[data-kubernetes-import-drawer]");
    const importForm = local?.querySelector("[data-kubernetes-import-form]");
    const importFile = local?.querySelector("[data-kubernetes-import-file]");
    const importDrop = local?.querySelector("[data-kubernetes-import-drop]");
    const importPreview = local?.querySelector("[data-kubernetes-import-preview]");
    const contextDrawer = local?.querySelector("[data-kubernetes-context-drawer]");
    const contextUpdateForm = local?.querySelector("[data-kubernetes-context-update-form]");
    const contextRenameForm = local?.querySelector("[data-kubernetes-context-rename-form]");
    const contextSearch = local?.querySelector("[data-kubernetes-context-search]");
    const connectionDrawer = root.querySelector("[data-kubernetes-connection-drawer]");
    const connectionDrawerBody = connectionDrawer?.querySelector("[data-kubernetes-connection-drawer-body]");
    const connectionDrawerTitle = connectionDrawer?.querySelector("[data-kubernetes-connection-drawer-title]");
    const hasWorkbench = Boolean(root.querySelector("[data-kubernetes-workbench]"));
    if (hasWorkbench) root.setAttribute("data-kubernetes-enhanced", "");
    let workbench = null;
    let detailController = null;
    let networkKind = "";
    let snapshotController = null;
    const applyNetworkKind = () => {
      const filter = root.querySelector("[data-kubernetes-network-kind]");
      if (filter) filter.value = networkKind;
      root.querySelectorAll("[data-kubernetes-network-row]").forEach(item => {
        item.hidden = Boolean(networkKind && item.dataset.kubernetesNetworkRow !== networkKind);
      });
    };
    let snapshotURL = location.href;
    let operationPending = false;
    let connectionController = null;
    const connectionCleanups = [];
    const replaceSnapshot = async (destination, options = {}) => {
      const scrollX = window.scrollX, scrollY = window.scrollY;
      snapshotController?.abort(); snapshotController = new AbortController();
      const controller = snapshotController;
      const refreshButtons = root.querySelectorAll("[data-kubernetes-refresh]");
      refreshButtons.forEach(button => { button.disabled = true; button.setAttribute("aria-busy", "true"); });
      root.querySelectorAll("[data-kubernetes-refresh-status]").forEach(status => { status.textContent = ""; });
      root.setAttribute("aria-busy", "true");
      try {
        const { response, document: page } = await fetchDocument(destination, { cache: "no-store", ...options.request, signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const incoming = page?.querySelector("[data-kubernetes-page]");
        if (!incoming) throw new Error("Kubernetes snapshot was not present in the response.");
        // Workload filters replace their own records, keeping other regions and disclosures stable.
        const selectors = options.workloadsOnly
          ? [".kubernetes-workload-controls", ".kubernetes-table-shell", '[data-kubernetes-section-facts="workloads"]']
          : ["[data-kubernetes-external-body]", ".kubernetes-workload-controls", ".kubernetes-table-shell", "[data-kubernetes-node-list]", ...["external", "workloads", "nodes"].map(id => `[data-kubernetes-section-facts="${id}"]`)];
        if (hasWorkbench) {
          // Scope filters apply to every view. Keep the canvas and detail panel
          // mounted so a refresh preserves the camera and selected resource.
          selectors.splice(0, selectors.length, ".kubernetes-workload-controls", ".kubernetes-facts",
            ".kubernetes-resource-navigation",
            ".kubernetes-table-shell", "[data-kubernetes-external-body]", "[data-kubernetes-node-list]");
          if (!options.workloadsOnly) selectors.unshift(".kubernetes-monitor-summary", "[data-kubernetes-alert-slot]");
        } else if (!options.resourcesOnly && !options.workloadsOnly) {
          selectors.unshift(".kubernetes-monitor-summary", "[data-kubernetes-alert-slot]");
        }
        const active = document.activeElement;
        const focusedLink = active?.closest("[data-kubernetes-snapshot-link], .kubernetes-status-tabs a, .kubernetes-sort-link");
        const focusHref = focusedLink?.getAttribute("href");
        const focusName = active?.closest(".kubernetes-toolbar") ? active.name : "";
        const replacements = selectors.map(selector => [root.querySelector(selector), incoming.querySelector(selector)]);
        if ((options.resourcesOnly || options.workloadsOnly) && replacements.some(([current, next]) => !current || !next)) throw new Error("Incomplete Kubernetes snapshot.");
        replacements.forEach(([current, next]) => { if (current && next) current.replaceWith(next); });
        if (hasWorkbench) {
          for (const attribute of ["kubernetesConnection", "kubernetesView", "kubernetesSectionName", "kubernetesTopologyMode"]) {
            root.dataset[attribute] = incoming.dataset[attribute];
          }
          applyNetworkKind();
        }
        applyColumns();
        const sourceTime = incoming.querySelector("[data-monitor-refresh-time]");
        const currentTime = root.querySelector("[data-monitor-refresh-time]");
        if (sourceTime && currentTime) {
          currentTime.dateTime = sourceTime.dateTime;
          currentTime.textContent = sourceTime.textContent;
        }
        root.dataset.kubernetesCanManage = incoming.dataset.kubernetesCanManage || root.dataset.kubernetesCanManage || "";
        root.dataset.kubernetesMode = incoming.dataset.kubernetesMode || root.dataset.kubernetesMode || "";
        root.dataset.kubernetesCanRedeploy = incoming.dataset.kubernetesCanRedeploy || root.dataset.kubernetesCanRedeploy || "";
        root.dataset.kubernetesCanScale = incoming.dataset.kubernetesCanScale || root.dataset.kubernetesCanScale || "";
        root.dataset.kubernetesCanRunCron = incoming.dataset.kubernetesCanRunCron || root.dataset.kubernetesCanRunCron || "";
        root.dataset.kubernetesCanLogs = incoming.dataset.kubernetesCanLogs || root.dataset.kubernetesCanLogs || "";
        if (options.pushHistory !== false) history.pushState({ kubernetesMonitor: true }, "", destination);
        snapshotURL = location.href;
        if (!options.workloadsOnly && !options.resourcesOnly) {
          const monitorLink = root.querySelector('.kubernetes-page-tabs a[aria-current="page"]');
          const nextLink = incoming.querySelector('.kubernetes-page-tabs a[aria-current="page"]');
          if (monitorLink && nextLink) monitorLink.href = nextLink.href;
        }
        replacements.forEach(([, next]) => { if (next?.isConnected) { renderIcons(next); localizeTimes(next); } });
        workbench?.update(options.request?.method === "POST" || new URL(destination).searchParams.get("refresh") === "1");
        if (focusHref && !active.isConnected) {
          [...root.querySelectorAll("a[href]")].find(link => link.getAttribute("href") === focusHref && link.getClientRects().length)?.focus({ preventScroll: true });
        } else if (focusName && !active.isConnected) {
          root.querySelector(".kubernetes-toolbar")?.elements.namedItem(focusName)?.focus({ preventScroll: true });
        }
        window.requestAnimationFrame(() => window.scrollTo(scrollX, scrollY));
        root.querySelectorAll("[data-kubernetes-refresh-status]").forEach(status => { status.textContent = root.dataset.kubernetesRefreshed; });
      } catch (error) {
        if (error?.name !== "AbortError") {
          root.querySelectorAll("[data-kubernetes-refresh-status]").forEach(status => { status.textContent = root.dataset.kubernetesRefreshFailed; });
          console.error(error);
        }
        throw error;
      } finally {
        // An older aborted request must not unlock controls owned by its successor.
        if (snapshotController === controller) {
          root.removeAttribute("aria-busy");
          refreshButtons.forEach(button => { button.disabled = false; button.removeAttribute("aria-busy"); });
        }
      }
    };
    root._restoreKubernetesSnapshot = () => {
      if (!root.querySelector("[data-kubernetes-section]") || location.pathname !== "/monitor/kubernetes" || ["connections", "local"].includes(new URL(location.href).searchParams.get("tab"))) return false;
      const sameCluster = new URL(snapshotURL).searchParams.get("cluster") === new URL(location.href).searchParams.get("cluster");
      replaceSnapshot(location.href, { pushHistory: false, workloadsOnly: sameCluster }).catch(() => {});
      return true;
    };
    setupMonitorRefresh(root, () => {
      if (root.getAttribute("aria-busy") === "true") return Promise.resolve();
      const destination = new URL(location.href);
      destination.searchParams.set("refresh", "0");
      return replaceSnapshot(destination.toString(), { pushHistory: false });
    }, cleanups, () => { if (!operationPending) snapshotController?.abort(); });
    const openDrawer = () => {
      if (!drawer || drawer.open) return;
      if (hasWorkbench && window.matchMedia("(min-width: 1120px)").matches) drawer.show();
      else drawer.showModal();
    };
    const openDetail = async (button, name = "") => {
      if (!drawer || !body) return;
      const url = button.dataset.kubernetesDetailUrl;
      if (!url) return;
      detailController?.abort();
      const controller = new AbortController();
      detailController = controller;
      title.textContent = name || button.closest("tr,article")?.querySelector("strong")?.textContent?.trim() || "Workload";
      meta.textContent = "";
      body.innerHTML = `<div class="kubernetes-drawer__loading"><span data-lucide="loader-circle" aria-hidden="true"></span>${escapeMarkup(kubernetesWords().loading)}</div>`;
      renderIcons(body);
      openDrawer();
      try {
        const detailResponse = await fetch(url, { headers: { "Accept": "application/json" }, signal: controller.signal });
        if (!detailResponse.ok) throw new Error(await detailResponse.text() || `HTTP ${detailResponse.status}`);
        const payload = await detailResponse.json();
        if (controller.signal.aborted || !drawer.open) return;
        const workload = payload?.Workload || {};
        title.textContent = workload.Name || title.textContent;
        meta.textContent = [workload.Namespace, workload.Kind, workload.Image].filter(Boolean).join(" · ");
        body.innerHTML = renderKubernetesDetail(payload, button, root);
        renderIcons(body);
      } catch (error) {
        if (error?.name !== "AbortError") body.innerHTML = `<div class="kubernetes-detail-empty" role="alert">${escapeMarkup(error?.message || kubernetesWords().loadFailed)}</div>`;
      }
    };
    workbench = window.ScriptBoardKubernetesWorkbench?.(root, {
      renderIcons, cleanups, locale: locale(),
      openWorkload: (url, name) => openDetail({ dataset: { kubernetesDetailUrl: url }, closest: () => null }, name),
      showResource(name, description, content) {
        detailController?.abort();
        title.textContent = name;
        meta.textContent = description;
        body.replaceChildren(...content);
        renderIcons(body);
        openDrawer();
      },
      closeDetails: () => drawer?.close(),
    });
    const onDetailClose = () => {
      detailController?.abort();
      workbench?.close();
    };
    const onSubmit = event => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      const workloadFilter = form.matches(".kubernetes-toolbar");
      const clusterSwitch = form.matches(".kubernetes-cluster-switch form");
      const operation = form.hasAttribute("data-kubernetes-confirm");
      if (!workloadFilter && !clusterSwitch && !operation) return;
      if (operationPending) { event.preventDefault(); return; }
      if (operation && confirmFormSubmission(event, form, event.submitter)) return;
      event.preventDefault();
      // Handle monitor forms here so search and cluster switches preserve the current page.
      const data = new FormData(form);
      if (!operation) {
        const destination = new URL(form.action);
        destination.search = new URLSearchParams(data).toString();
        replaceSnapshot(destination.toString(), { workloadsOnly: workloadFilter }).catch(() => {});
        return;
      }
      data.set("return_to", location.pathname + location.search);
      operationPending = true;
      const submitter = event.submitter;
      if (submitter) submitter.disabled = true;
      const inDrawer = drawer?.contains(form);
      replaceSnapshot(form.action, { workloadsOnly: true, pushHistory: false, request: { method: "POST", body: data } })
        .then(() => {
          if (inDrawer && drawer.open) return openDetail({ dataset: { kubernetesDetailUrl: form.action.replace(/\/operate$/, "/details") }, closest: () => null });
        }).catch(() => {}).finally(() => { operationPending = false; if (submitter) submitter.disabled = false; });
    };
    const clearConnectionBindings = () => connectionCleanups.splice(0).forEach(cleanup => cleanup());
    const renderConnectionPage = page => {
      if (!connectionDrawerBody) return;
      const connectionPage = page?.querySelector("[data-kubernetes-connection-page]");
      const layout = connectionPage?.querySelector(".kubernetes-connection-layout");
      if (!connectionPage || !layout) throw new Error("Kubernetes connection form was not present in the response.");
      clearConnectionBindings();
      connectionDrawerBody.replaceChildren();
      const alert = connectionPage.querySelector(".kubernetes-alert");
      if (alert) connectionDrawerBody.append(alert);
      connectionDrawerBody.append(layout);
      const heading = connectionPage.querySelector("h1");
      if (connectionDrawerTitle && heading) connectionDrawerTitle.textContent = heading.textContent.trim();
      renderIcons(connectionDrawerBody);
      bindKubernetesConnection(connectionDrawerBody, connectionCleanups);
      const form = connectionDrawerBody.querySelector("[data-kubernetes-connection-form]");
      const onConnectionSubmit = async event => {
        event.preventDefault();
        const submitter = event.submitter;
        if (submitter) { submitter.disabled = true; submitter.setAttribute("aria-busy", "true"); }
        try {
          const response = await fetch(form.action, { method: "POST", body: new FormData(form), headers: { "Accept": "text/html" } });
          if (response.redirected) {
            window.location.assign(response.url);
            return;
          }
          const markup = await response.text();
          const nextPage = new DOMParser().parseFromString(markup, "text/html");
          if (!response.ok && !nextPage.querySelector("[data-kubernetes-connection-page]")) throw new Error(markup.trim() || `HTTP ${response.status}`);
          renderConnectionPage(nextPage);
        } catch (error) {
          connectionDrawerBody.innerHTML = `<div class="kubernetes-detail-empty" role="alert">${escapeMarkup(error?.message || kubernetesWords().loadFailed)}</div>`;
        } finally {
          if (submitter?.isConnected) { submitter.disabled = false; submitter.removeAttribute("aria-busy"); }
        }
      };
      form?.addEventListener("submit", onConnectionSubmit);
      connectionCleanups.push(() => form?.removeEventListener("submit", onConnectionSubmit));
    };
    const openConnectionDrawer = async link => {
      if (!connectionDrawer || !connectionDrawerBody) return;
      connectionController?.abort();
      connectionController = new AbortController();
      clearConnectionBindings();
      connectionDrawerBody.innerHTML = `<div class="kubernetes-drawer__loading"><span data-lucide="loader-circle" aria-hidden="true"></span>${escapeMarkup(kubernetesWords().loading)}</div>`;
      renderIcons(connectionDrawerBody);
      if (!connectionDrawer.open) connectionDrawer.showModal();
      try {
        const { response, document: page } = await fetchDocument(link.href, { cache: "no-store", signal: connectionController.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        renderConnectionPage(page);
      } catch (error) {
        if (error?.name !== "AbortError") connectionDrawerBody.innerHTML = `<div class="kubernetes-detail-empty" role="alert">${escapeMarkup(error?.message || kubernetesWords().loadFailed)}</div>`;
      }
    };
    const onClick = event => {
      if (event.target.closest("[data-kubernetes-refresh]")) {
        event.preventDefault();
        if (root.getAttribute("aria-busy") === "true" || operationPending) return;
        const destination = new URL(location.href);
        destination.searchParams.set("refresh", "1");
        replaceSnapshot(destination.toString(), { pushHistory: false, resourcesOnly: true }).catch(() => {});
        return;
      }
      const expand = event.target.closest("[data-kubernetes-expand-all]");
      if (expand || event.target.closest("[data-kubernetes-collapse-all]")) {
        root.querySelectorAll("[data-kubernetes-section]").forEach(section => { section.open = !!expand; });
        return;
      }
      const connectionLink = event.target.closest("[data-kubernetes-connection-open]");
      if (connectionLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        openConnectionDrawer(connectionLink);
        return;
      }
      const snapshotLink = event.target.closest(".kubernetes-status-tabs a,.kubernetes-sort-link,[data-kubernetes-snapshot-link]");
      if (snapshotLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (operationPending) return;
        replaceSnapshot(snapshotLink.href, { pushHistory: true, workloadsOnly: true }).catch(() => {});
        return;
      }
      const detail = event.target.closest("[data-kubernetes-detail-url]");
      if (detail) {
        event.preventDefault();
        if (detail.dataset.kubernetesWorkloadKey) workbench?.selectWorkload(detail.dataset.kubernetesWorkloadKey, detail);
        openDetail(detail);
        return;
      }
      if (event.target.closest("[data-kubernetes-import-open]")) {
        if (importDrawer && !importDrawer.open) importDrawer.showModal();
        return;
      }
      if (event.target.closest("[data-kubernetes-import-close]")) {
        importDrawer?.close();
        return;
      }
      const editContext = event.target.closest("[data-kubernetes-context-edit]");
      if (editContext) {
        const row = editContext.closest("[data-kubernetes-context-row]");
        const name = row?.dataset.contextName || "";
        if (contextUpdateForm) {
          contextUpdateForm.elements.context.value = name;
          contextUpdateForm.elements.cluster.value = row?.dataset.contextCluster || "";
          contextUpdateForm.elements.user.value = row?.dataset.contextUser || "";
          contextUpdateForm.elements.namespace.value = row?.dataset.contextNamespace || "";
        }
        if (contextRenameForm) {
          contextRenameForm.elements.context.value = name;
          contextRenameForm.elements.name.value = name;
        }
        const contextTitle = contextDrawer?.querySelector("[data-kubernetes-context-title]");
        if (contextTitle) contextTitle.textContent = name;
        if (contextDrawer && !contextDrawer.open) contextDrawer.showModal();
        return;
      }
      if (event.target.closest("[data-kubernetes-context-close]")) {
        contextDrawer?.close();
        return;
      }
      if (event.target.closest("[data-kubernetes-connection-close]")) {
        connectionController?.abort();
        clearConnectionBindings();
        connectionDrawer?.close();
        return;
      }
      if (event.target.closest("[data-kubernetes-drawer-close]")) drawer?.close();
    };
    const onDrawerClick = event => {
      if (event.target === drawer && drawer.matches(":modal")) drawer.close();
    };
    root.addEventListener("click", onClick);
    root.addEventListener("submit", onSubmit);
    const onImportDrawerClick = event => { if (event.target === importDrawer) importDrawer.close(); };
    const onContextDrawerClick = event => { if (event.target === contextDrawer) contextDrawer.close(); };
    const onConnectionDrawerClick = event => {
      if (event.target !== connectionDrawer) return;
      connectionController?.abort();
      clearConnectionBindings();
      connectionDrawer.close();
    };
    const onConnectionDrawerClose = () => {
      connectionController?.abort();
      clearConnectionBindings();
    };
    const onImportFile = async () => {
      const file = importFile?.files?.[0];
      if (!file || !importForm || !importPreview) return;
      const filename = importForm.querySelector("[data-kubernetes-import-filename]");
      const error = importForm.querySelector("[data-kubernetes-import-error]");
      if (filename) filename.textContent = file.name;
      if (error) error.hidden = true;
      importPreview.hidden = true;
      try {
        const response = await fetch(local.dataset.importPreviewUrl, {method: "POST", body: new FormData(importForm), headers: {"Accept": "application/json"}});
        if (!response.ok) throw new Error((await response.text()).trim() || `HTTP ${response.status}`);
        const payload = await response.json();
        importPreview.querySelector("[data-import-clusters]").textContent = payload.clusters ?? 0;
        importPreview.querySelector("[data-import-users]").textContent = payload.users ?? 0;
        importPreview.querySelector("[data-import-contexts]").textContent = payload.contexts ?? 0;
        const conflicts = Array.isArray(payload.conflicts) ? payload.conflicts : [];
        importPreview.querySelector("[data-import-conflicts]").textContent = conflicts.length ? `${conflicts.length} conflict(s): ${conflicts.join(", ")}` : "No name conflicts.";
        importPreview.hidden = false;
      } catch (failure) {
        if (error) { error.textContent = failure?.message || "Unable to inspect kubeconfig."; error.hidden = false; }
      }
    };
    const isKubeconfigFileDrag = dataTransfer => Array.from(dataTransfer?.types || []).includes("Files");
    const onImportDragOver = event => {
      if (!isKubeconfigFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      importDrop?.classList.add("is-dragging");
    };
    const onImportDragLeave = event => {
      if (event.relatedTarget && importDrop?.contains(event.relatedTarget)) return;
      importDrop?.classList.remove("is-dragging");
    };
    const onImportDrop = event => {
      if (!isKubeconfigFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      importDrop?.classList.remove("is-dragging");
      const file = event.dataTransfer?.files?.[0];
      if (!file || !importFile) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      importFile.files = transfer.files;
      onImportFile();
    };
    const onContextSearch = () => {
      const query = (contextSearch?.value || "").trim().toLocaleLowerCase();
      local?.querySelectorAll("[data-kubernetes-context-row]").forEach(row => {
        row.hidden = query !== "" && ![row.dataset.contextName, row.dataset.contextCluster, row.dataset.contextUser, row.dataset.contextNamespace].some(value => (value || "").toLocaleLowerCase().includes(query));
      });
    };
    const onClusterChange = event => {
      const select = event.target.closest("[data-kubernetes-cluster-select]") || (hasWorkbench && event.target.closest(".kubernetes-toolbar select[name=host]"));
      if (select && root.contains(select)) {
        if (select.hasAttribute("data-kubernetes-cluster-select")) networkKind = "";
        select.form?.requestSubmit();
      }
      if (event.target.matches("[data-kubernetes-network-kind]")) {
        networkKind = event.target.value;
        applyNetworkKind();
      }
    };
    root.addEventListener("change", onClusterChange);
    drawer?.addEventListener("click", onDrawerClick);
    drawer?.addEventListener("close", onDetailClose);
    importDrawer?.addEventListener("click", onImportDrawerClick);
    contextDrawer?.addEventListener("click", onContextDrawerClick);
    connectionDrawer?.addEventListener("click", onConnectionDrawerClick);
    connectionDrawer?.addEventListener("close", onConnectionDrawerClose);
    importFile?.addEventListener("change", onImportFile);
    importDrop?.addEventListener("dragover", onImportDragOver);
    importDrop?.addEventListener("dragleave", onImportDragLeave);
    importDrop?.addEventListener("drop", onImportDrop);
    contextSearch?.addEventListener("input", onContextSearch);
    cleanups.push(() => {
      delete root._restoreKubernetesSnapshot;
      snapshotController?.abort();
      connectionController?.abort();
      clearConnectionBindings();
      root.removeEventListener("click", onClick);
      root.removeEventListener("submit", onSubmit);
      root.removeEventListener("change", onClusterChange);
      drawer?.removeEventListener("click", onDrawerClick);
      drawer?.removeEventListener("close", onDetailClose);
      detailController?.abort();
      importDrawer?.removeEventListener("click", onImportDrawerClick);
      contextDrawer?.removeEventListener("click", onContextDrawerClick);
      connectionDrawer?.removeEventListener("click", onConnectionDrawerClick);
      connectionDrawer?.removeEventListener("close", onConnectionDrawerClose);
      importFile?.removeEventListener("change", onImportFile);
      importDrop?.removeEventListener("dragover", onImportDragOver);
      importDrop?.removeEventListener("dragleave", onImportDragLeave);
      importDrop?.removeEventListener("drop", onImportDrop);
      contextSearch?.removeEventListener("input", onContextSearch);
      if (drawer?.open) drawer.close();
      if (importDrawer?.open) importDrawer.close();
      if (contextDrawer?.open) contextDrawer.close();
    });
  }

  function bindKubernetesConnection(root, cleanups) {
    const form = root?.querySelector("[data-kubernetes-connection-form]");
    const button = root?.querySelector("[data-kubernetes-test]");
    const result = root?.querySelector("[data-kubernetes-test-result]");
    if (!form || !button || !result) return;
    const message = result.querySelector("[data-kubernetes-test-message]");
    const onClick = async () => {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      result.hidden = false;
      if (message) message.textContent = kubernetesWords().testing;
      try {
        const response = await fetch("/monitor/kubernetes/connections/test", { method: "POST", body: new FormData(form), headers: { "Accept": "application/json" } });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
        const capabilities = payload.capabilities || {};
        result.querySelectorAll("[data-capability]").forEach(item => {
          const supported = capabilities[item.dataset.capability] === true;
          item.dataset.supported = supported ? "true" : "false";
          item.querySelector("svg")?.replaceWith(makeIcon(supported ? "check" : "minus"));
        });
        if (message) message.textContent = kubernetesWords().connected;
      } catch (error) {
        result.querySelectorAll("[data-capability]").forEach(item => item.dataset.supported = "false");
        if (message) message.textContent = error?.message || kubernetesWords().testFailed;
      } finally {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
    };
    button.addEventListener("click", onClick);
    cleanups.push(() => {
      button.removeEventListener("click", onClick);
    });
  }

  function initSecurityDefenseSegments(cleanups) {
    const root = document.querySelector("[data-security-defense-segments]");
    if (!root) return;
    const controller = new AbortController();
    cleanups.push(() => controller.abort());

    const segmentURL = (mode, sourceURL = location.href) => {
      const url = new URL(sourceURL, location.href);
      url.searchParams.set("tab", "defense");
      url.searchParams.set("full", "1");
      url.searchParams.delete("bans");
      url.searchParams.delete("ban_page");
      if (mode === "capabilities") {
        url.searchParams.set("skip_bans", "1");
        url.searchParams.delete("only_bans");
      } else {
        url.searchParams.set("only_bans", "1");
        url.searchParams.delete("skip_bans");
      }
      return url.href;
    };
    const showFailure = (names, retry) => names.forEach(name => {
      const slot = document.querySelector(`[data-security-defense-segment="${name}"]`);
      if (!slot) return;
      const state = document.createElement("div");
      state.className = "data-load-state data-load-state--error security-segment-error";
      state.dataset.securityDefenseSegment = name;
      state.setAttribute("role", "alert");
      state.innerHTML = `<span class="data-load-state__icon" data-lucide="triangle-alert" aria-hidden="true"></span><div><strong>${words().loadFailed}</strong><button class="button button--compact" type="button">${words().retry}</button></div>`;
      state.querySelector("button")?.addEventListener("click", retry, { once: true });
      slot.replaceWith(state);
      renderIcons(state);
    });
    const load = async (mode, names, sourceURL = location.href, options = {}) => {
      try {
        const result = await fetchDocument(segmentURL(mode, sourceURL), { cache: "no-store", signal: controller.signal });
        if (!result.response.ok || !result.document) throw new Error(`HTTP ${result.response.status}`);
        names.forEach(name => {
          const current = document.querySelector(`[data-security-defense-segment="${name}"]`);
          const next = result.document.querySelector(`[data-security-defense-segment="${name}"]`);
          if (current && next) current.replaceWith(document.importNode(next, true));
        });
        renderIcons(document.querySelector("[data-security-page]"));
        localizeTimes(document.querySelector("[data-security-page]"));
        if (options.pushState) {
          history.pushState({ pjax: true }, "", sourceURL);
          updateShellLocation(sourceURL);
        }
      } catch (error) {
        if (error?.name !== "AbortError") showFailure(names, () => load(mode, names, sourceURL, options));
      }
    };
    let sortPending = false;
    const onSort = async event => {
      const link = event.target.closest(".security-sort-link");
      if (!link || !root.contains(link) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (sortPending) return;
      sortPending = true;
      const firewall = document.querySelector('[data-security-defense-segment="firewall"]');
      firewall?.setAttribute("aria-busy", "true");
      root.querySelectorAll(".security-sort-link").forEach(item => item.setAttribute("aria-disabled", "true"));
      try {
        // Sorting is a firewall-segment concern; retain the page shell and all other loaded protection data.
        await load("capabilities", ["firewall"], link.href, { pushState: true });
      } finally {
        sortPending = false;
        const current = document.querySelector('[data-security-defense-segment="firewall"]');
        current?.removeAttribute("aria-busy");
        current?.querySelectorAll(".security-sort-link").forEach(item => item.removeAttribute("aria-disabled"));
      }
    };
    root.addEventListener("click", onSort);
    cleanups.push(() => root.removeEventListener("click", onSort));
    load("capabilities", ["detection", "components", "firewall"]);
    load("bans", ["fail2ban"]);
  }

  function initKubernetesConnection(cleanups) {
    bindKubernetesConnection(document.querySelector("[data-kubernetes-connection-page]"), cleanups);
  }

  function initWorkbench(cleanups) {
    const root = document.querySelector('[data-workbench]');
    if (!root) return;
    let cancelled = false, dispose;
    cleanups.push(() => { cancelled = true; dispose?.(); });
    loadScriptAsset('/assets/workbench.js', () => window.ScriptBoardWorkbench).then(init => {
      if (!cancelled && root.isConnected) dispose = init(root, renderIcons, { showActionDialog });
    }).catch(() => { /* The server-rendered editor remains available if enhancement fails. */ });
  }

  function initPage(options = {}) {
    const cleanups = [];
    cleanupPage = () => {
      // 修复：软导航离开监控页时主动关闭流程卡片 SSE，避免订阅泄漏。
      window.ScriptBoardDashboardFlows?.cleanup?.();
      cleanups.splice(0).forEach(cleanup => cleanup());
    };
    renderIcons();
    applySidebarCollapsed(readSidebarCollapsed());
    localizeTimes();
    initMarkdownPreview();
    initWorkbench(cleanups);
    const workflowRoot = document.querySelector("[data-workflow]");
    if (workflowRoot) loadScriptAsset("/assets/workflow.js", () => window.ScriptBoardWorkflow).then(init => { if (workflowRoot.isConnected) init(workflowRoot); });
    // Keep the jump dialog available after history navigation finishes replacing the listing.
    const fileJumpOpener = document.querySelector('[data-file-jump-open]');
    if (fileJumpOpener) fileJumpOpener.hidden = Boolean(options.deferFileJump);
    if (!options.deferFileJump && window.ScriptBoardFileJump) cleanups.push(window.ScriptBoardFileJump({ navigate, renderIcons, makeIcon }));
    initScriptPreview();
    initTextPreviewPager(cleanups);
    initPasswordControls(document, cleanups);
    initCopyControls(document, cleanups);
    initFileDropUpload(document, cleanups);
    initFileVisibilityToggle(document, cleanups);
    initFileSelection(document, cleanups);
    if (!options.deferFileQuickAccess) {
      initFileQuickAccess(document, cleanups);
    }
	initFileOperation(cleanups);
    initDirectoryPickers(document, cleanups);
    initQuickCreateDefaults(document, cleanups);
    initOverview(cleanups);
    initOverviewDrawer(cleanups);
    initApplications(cleanups);
    initContainers(cleanups);
    initKubernetes(cleanups);
    initKubernetesConnection(cleanups);
    initLiveLog(cleanups);
    initStaticLogControls(cleanups);
    initRun(cleanups);
    // 修复：软导航进入监控页后重新挂载流程卡片的 SSE 订阅，恢复最近运行的节点状态。
    if (document.body.classList.contains("custom-dashboard-monitor")) {
      window.ScriptBoardDashboardFlows?.init?.(document);
    }
    initGroupedRecords(cleanups);
    const quickRunReorder = document.querySelector("[data-quick-run-reorder-url]");
    if (quickRunReorder) cleanups.push(initQuickRunReordering(quickRunReorder));
    const documentReorder = document.querySelector("[data-document-reorder-url]");
    if (documentReorder) cleanups.push(initDocumentReordering(documentReorder));
    initScheduleCron(cleanups);
    initExternalEntryForm(document, cleanups);
	initVariableForm(document, cleanups);
    initDisplaySettings(cleanups);
    initEmbeddingSettings(document, cleanups);
	initSecurityDialogs(cleanups);
	initMySQLDrawers(cleanups);
    initExternalKeyManagers(cleanups);
    initStateBackupDrawers(cleanups);
    initTrashCleanupDrawer(cleanups);
    initSecurityBanDrawer(cleanups);
    initSecurityDefenseSegments(cleanups);
    initUpdateSourceDrawer(cleanups);
    const websiteForm = document.querySelector("[data-website-monitor-form]");
    if (websiteForm) cleanups.push(initWebsiteMonitorForm(websiteForm));
    const websiteMonitoring = document.querySelector("[data-website-monitoring],[data-website-detail]");
    if (websiteMonitoring) cleanups.push(initWebsiteMonitoring(websiteMonitoring));
    const websiteNginx = document.querySelector("[data-website-nginx]");
    if (websiteNginx) cleanups.push(initWebsiteNginx(websiteNginx));
    const websiteConfigTransfer = document.querySelector("[data-website-config-transfer]");
    if (websiteConfigTransfer) cleanups.push(initWebsiteConfigTransfer(websiteConfigTransfer));
  }

  document.addEventListener("click", event => {
    const sidebarCollapse = event.target.closest("[data-sidebar-collapse]");
    if (sidebarCollapse) {
      applySidebarCollapsed(!document.body.classList.contains("sidebar-collapsed"), true);
      return;
    }
    const sidebarControl = event.target.closest("[data-sidebar-toggle]");
    if (sidebarControl) {
      setSidebar(!document.body.classList.contains("sidebar-open"));
      return;
    }
    if (event.target.closest("[data-sidebar-close]")) {
      setSidebar(false);
      return;
    }
    if (taskPanelState && event.target.closest(".task-panel-scrim,[data-task-panel-close]")) {
      closeTaskPanel(true);
      return;
    }
    const timeoutPreset = event.target.closest("[data-timeout-preset]");
    if (timeoutPreset) {
      const form = timeoutPreset.closest("form");
      const input = form?.querySelector('input[name="timeout_seconds"]');
      if (input) {
        input.value = timeoutPreset.dataset.timeoutPreset;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        timeoutPreset.closest(".timeout-presets")?.querySelectorAll("[data-timeout-preset]").forEach(chip => {
          chip.classList.toggle("on", chip === timeoutPreset);
        });
      }
      return;
    }
    let link = event.target.closest("a[href]");
    if (!link && !event.target.closest("button,input,select,textarea,form,label,[role='button']")) {
      link = event.target.closest("[data-external-entry-row]")?.querySelector("a[data-task-link]") || null;
    }
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const destination = new URL(link.href, location.href);
    if (isNativeLink(link, destination)) return;
    event.preventDefault();
    if (link.getAttribute("aria-disabled") === "true") return;
    if (taskPanelState && link.closest(".task-panel")) {
      const returnURL = taskPanelState.returnURL;
      if (destination.href === returnURL) {
        closeTaskPanel(true);
      } else if (link.matches("[data-task-link]") && (destination.pathname.startsWith("/settings/") || matchMedia("(min-width: 761px)").matches)) {
        openTask(destination.href, false, link);
      } else {
        closeTaskPanel(false);
        history.replaceState({ pjax: true }, "", destination.href);
        navigate(destination.href, false);
      }
      return;
    }
    if (link.matches("[data-task-link]") && (destination.pathname.startsWith("/settings/") || matchMedia("(min-width: 761px)").matches)) {
      openTask(destination.href, true, link);
    } else {
      const mainNavigation = link.matches(".sidebar-nav a");
      const securityTab = link.matches("[data-security-tabs] a");
      const partialRegion = databaseRegionSelector(link, destination);
      if (securityTab) {
        link.closest("[data-security-tabs]")?.querySelectorAll("a[aria-current]").forEach(tab => tab.removeAttribute("aria-current"));
        link.setAttribute("aria-current", "page");
        link.setAttribute("aria-busy", "true");
      }
      navigate(destination.href, true, {
        deferredData: isDeferredDataURL(destination.href),
        immediate: mainNavigation || securityTab,
        title: mainNavigation ? navigationTitle(link) : undefined,
        focusSelector: link.dataset.focusAfterNavigation,
        // 页签切换、排序、分页等同路径导航保持滚动位置，避免整页“刷新感”。
        preserveScroll: link.hasAttribute("data-preserve-scroll") || destination.pathname === location.pathname,
        regionSelector: partialRegion,
      });
    }
  });

  // 与 app.css 中“末行/末卡片菜单向上翻开”的规则保持一致，避免 CSS 与 JS 定位结论互相打架。
  const cssFlipUpMenus = ".records-table tbody tr:last-child .action-menu, .ordered-records > li:last-child .action-menu, .qr-grid > li:nth-last-child(-n+2) .action-menu";

  function positionActionMenu(menu) {
    const panel = menu?.querySelector(":scope > div");
    const trigger = menu?.querySelector(":scope > summary");
    if (!panel || !trigger) return;
    panel.style.removeProperty("top");
    panel.style.removeProperty("bottom");
    panel.style.removeProperty("left");
    panel.style.removeProperty("right");
    panel.style.removeProperty("--action-menu-max-height");
    const useTopLayer = typeof panel.showPopover === "function";
    if (useTopLayer && !panel.matches(":popover-open")) {
      panel.setAttribute("popover", "manual");
      panel.showPopover();
    }
    const triggerBounds = trigger.getBoundingClientRect();
    const viewportMargin = 8;
    const gap = 5;
    const spaceAbove = Math.max(0, triggerBounds.top - viewportMargin - gap);
    const spaceBelow = Math.max(0, innerHeight - triggerBounds.bottom - viewportMargin - gap);
    const desiredHeight = panel.scrollHeight;
    const openDown = !menu.matches(cssFlipUpMenus) && (spaceBelow >= Math.min(desiredHeight, 240) || spaceBelow >= spaceAbove);
    const availableHeight = openDown ? spaceBelow : spaceAbove;
    panel.style.top = openDown ? `calc(100% + ${gap}px)` : "auto";
    panel.style.bottom = openDown ? "auto" : `calc(100% + ${gap}px)`;
    panel.style.setProperty("--action-menu-max-height", `${Math.max(48, Math.floor(availableHeight))}px`);
    if (useTopLayer) {
      const panelBounds = panel.getBoundingClientRect();
      const alignLeft = matchMedia("(max-width: 760px)").matches;
      const desiredLeft = alignLeft ? triggerBounds.left : triggerBounds.right - panelBounds.width;
      const left = Math.max(viewportMargin, Math.min(desiredLeft, innerWidth - viewportMargin - panelBounds.width));
      const top = openDown
        ? triggerBounds.bottom + gap
        : Math.max(viewportMargin, triggerBounds.top - gap - panelBounds.height);
      panel.style.top = `${Math.round(top)}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panel.style.left = `${Math.round(left)}px`;
    }
  }

  // Action lists grow over time; choose the usable side of the trigger and scroll inside the viewport.
  document.addEventListener("toggle", event => {
    const menu = event.target;
    if (!(menu instanceof HTMLDetailsElement) || !menu.matches(".action-menu")) return;
    const panel = menu.querySelector(":scope > div");
    if (!panel) return;
    if (menu.open) {
      positionActionMenu(menu);
      return;
    }
    // 关闭时清掉内联定位，让 CSS 在下次打开的瞬时窗口先接管，避免残留旧几何下的位置。
    if (typeof panel.hidePopover === "function") {
      try { panel.hidePopover(); } catch (_) {}
    }
    panel.style.removeProperty("top");
    panel.style.removeProperty("bottom");
    panel.style.removeProperty("left");
    panel.style.removeProperty("right");
    panel.style.removeProperty("--action-menu-max-height");
  }, true);
  window.addEventListener("resize", () => {
    document.querySelectorAll(".action-menu[open]").forEach(positionActionMenu);
  });
  document.addEventListener("scroll", event => {
    // 修复菜单自身滚动时反复重算几何位置、打断原生滚动条拖动；仅外层滚动需要重新定位。
    if (event.target instanceof Element && event.target.matches(".action-menu > div")) return;
    document.querySelectorAll(".action-menu[open]").forEach(positionActionMenu);
  }, true);

  document.addEventListener("click", event => {
    const menu = event.target.closest(".action-menu");
    document.querySelectorAll(".action-menu[open]").forEach(open => {
      if (open !== menu) open.removeAttribute("open");
    });
    const fileSort = event.target.closest(".file-sort");
    document.querySelectorAll(".file-sort[open]").forEach(open => {
      if (open !== fileSort) open.removeAttribute("open");
    });
  });

  document.addEventListener("submit", event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
    const submitter = event.submitter || (form.matches("[data-file-search]") ? form.querySelector("[data-search-submit]") : null);
    if (confirmFormSubmission(event, form, submitter)) return;
    if (submitter) {
      if (submitter.name) {
        const mirror = document.createElement("input");
        mirror.type = "hidden";
        mirror.name = submitter.name;
        mirror.value = submitter.value;
        mirror.dataset.submitterMirror = "";
        form.append(mirror);
      }
      submitter.dataset.submitOriginal = submitter.innerHTML;
      submitter.dataset.submitOriginalMinWidth = submitter.style.minWidth;
      submitter.dataset.submitOriginalWidth = submitter.style.width;
      const submitterWidth = `${submitter.getBoundingClientRect().width}px`;
      submitter.style.minWidth = submitterWidth;
      submitter.style.width = submitterWidth;
      submitter.textContent = submitter.dataset.pendingLabel || words().processing;
      submitter.disabled = true;
      submitter.setAttribute("aria-busy", "true");
    }
    form.setAttribute("aria-busy", "true");
    const databasePartialRegion = databaseRegionSelector(form, new URL(formActionURL(form, event.submitter), location.href));
    if (form.matches("[data-login-form]")) {
      event.preventDefault();
      submitLogin(form, submitter);
    } else if (form.hasAttribute("data-connection-test")) {
      event.preventDefault();
      submitConnectionTest(form, submitter);
    } else if (form.method.toLowerCase() === "get" && databasePartialRegion) {
      event.preventDefault();
      submitAsync(form, submitter, { regionSelector: databasePartialRegion, pushHistory: true });
    } else if (form.hasAttribute("data-file-upload-form")) {
      event.preventDefault();
      submitFileUpload(form);
    } else if (form.hasAttribute("data-update-apply")) {
      event.preventDefault();
      submitUpdateApply(form, submitter);
    } else if (form.hasAttribute("data-service-restart")) {
      event.preventDefault();
      submitServiceRestart(form, submitter);
    } else if (form.hasAttribute("data-async") || form.closest(".task-panel .settings-editor")) {
      event.preventDefault();
      submitAsync(form, submitter);
	} else if (form.closest("[data-custom-tabs-page]")) {
		event.preventDefault();
		form.dataset.asyncRefresh = "[data-custom-tabs-page]";
		submitAsync(form, submitter);
    } else if (form.method.toLowerCase() === "post" &&
        document.querySelector("[data-app-shell]") &&
        !form.hasAttribute("data-native") &&
        new URL(formActionURL(form, event.submitter)).origin === location.origin &&
        new URL(formActionURL(form, event.submitter)).pathname !== "/logout") {
      event.preventDefault();
      submitAsync(form, submitter, { fullNavigationOnSuccess: true });
    }
  });

  document.addEventListener("keydown", event => {
    const editing = event.target.matches("input,textarea,select,[contenteditable='true']");
    if (event.key === "Escape" && activeFileConflictDialog) return;
    if (taskPanelState && event.key === "Tab") {
      const panel = taskPanelState.host.querySelector("[data-task-panel]");
      const focusable = [...panel.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]):not([type='hidden']),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])")]
        .filter(element => !element.hidden && element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        panel.focus();
      } else {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (event.target === first || !panel.contains(event.target))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && event.target === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    if (event.key === "Escape") {
      if (taskPanelRequest) {
        event.preventDefault();
        cancelTaskPanelRequest();
        return;
      }
      if (taskPanelState) {
        event.preventDefault();
        closeTaskPanel(true);
        return;
      }
      if (document.body.classList.contains("sidebar-open")) {
        event.preventDefault();
        setSidebar(false);
        return;
      }
      const openMenu = document.querySelector(".action-menu[open],.ledger-disclosure[open],.file-sort[open]");
      if (openMenu) {
        event.preventDefault();
        openMenu.removeAttribute("open");
      }
    }
    if (event.key === "/" && !editing) {
      const search = document.querySelector('main input[type="search"]');
      if (search) {
        event.preventDefault();
        search.focus();
      }
    }
    if (typeof event.key === "string" && event.key.toLowerCase() === "p" && !editing) {
      const run = document.querySelector("[data-run-events-url]");
      if (run?._toggleLogPause) {
        event.preventDefault();
        run._toggleLogPause();
      }
    }
  });

  window.addEventListener("popstate", event => {
    if (taskPanelHistoryClosePending) {
      taskPanelHistoryClosePending = false;
      if (taskPanelGroupRefreshAfterClose) {
        const refresh = taskPanelGroupRefreshAfterClose;
        taskPanelGroupRefreshAfterClose = null;
        refreshExternalGroup(refresh.groupID, { reopenManager: refresh.reopenManager });
      } else if (taskPanelRefreshAfterCloseURL) {
        const refreshURL = taskPanelRefreshAfterCloseURL;
        taskPanelRefreshAfterCloseURL = "";
        navigate(refreshURL, false);
      }
      return;
    }
    if (taskPanelState) {
      closeTaskPanel(false);
      return;
    }
    if (event.state?.task) {
      openTask(event.state.taskURL || location.href, false);
      return;
    }
    const workflow = document.querySelector("[data-workflow]");
    if (location.pathname === "/workflow" && workflow?.restoreWorkflowTab) {
      workflow.restoreWorkflowTab();
      return;
    }
    if (document.querySelector("[data-kubernetes-page]")?._restoreKubernetesSnapshot?.()) return;
    const navigationLink = mainNavigationLink(location.href, true);
    const databaseHistoryRegion = event.state?.regionSelector || (
      document.querySelector("[data-database-workspace]") && location.pathname === "/resources/databases"
        ? "[data-mysql-instances-region]"
        : ""
    );
    navigate(location.href, false, {
      deferredData: isDeferredDataURL(location.href),
      title: navigationLink ? navigationTitle(navigationLink) : undefined,
      preserveScroll: Boolean(databaseHistoryRegion),
      regionSelector: databaseHistoryRegion,
    });
  });

  // Fix: render icon hover labels in the browser top layer so drawers,
  // dialogs, and clipped record containers cannot cover copy feedback.
  initIconTooltipLayer();
  initPage();
  initStatus();
})();

document.addEventListener("change", function (event) {
  const select = event.target.closest("[data-dashboard-card-type]");
  if (!select) return;
  const form = select.closest("form");
  if (!form) return;
  const type = select.value;
  const website = type === "website";
  const registry = type === "registry";
  const flow = type === "flow";
  form.querySelectorAll("[data-dashboard-http-field]").forEach((field) => { field.hidden = website || registry || flow; });
  form.querySelectorAll("[data-dashboard-refresh-field]").forEach((field) => { field.hidden = website || flow; });
  form.querySelectorAll("[data-dashboard-flow-field]").forEach((field) => {
    field.hidden = !flow;
    const input = field.querySelector("textarea");
    if (input) input.required = flow;
  });
  form.querySelectorAll("[data-dashboard-card-types]").forEach((field) => {
    field.hidden = !field.dataset.dashboardCardTypes.split(",").includes(type);
    field.querySelectorAll("[data-dashboard-expression-required]").forEach((input) => {
      input.required = !field.hidden;
    });
  });
  const websiteField = form.querySelector("[data-dashboard-website-field]");
  if (websiteField) websiteField.hidden = !website;
  const registryField = form.querySelector("[data-dashboard-registry-field]");
  if (registryField) {
    registryField.hidden = !registry;
    registryField.querySelectorAll("input, textarea, select").forEach((input) => {
      input.disabled = !registry;
      if (input.name === "registry_endpoint" || input.name === "registry_images") input.required = registry;
    });
  }
  const valueLabel = form.querySelector("[data-dashboard-value-expression-label]");
  const valueInput = form.querySelector("[data-dashboard-value-expression-input]");
  const valueHint = form.querySelector("[data-dashboard-value-expression-hint]");
  const labels = { number: "取值表达式", percentage: "百分比表达式", quota: "已用额度表达式" };
  const placeholders = { number: "data.value", percentage: "data.used / data.total * 100", quota: "data.used" };
  const hints = { number: "字符串使用 JSON 路径；数字支持路径与 + − × ÷、括号运算", percentage: "支持 JSON 路径与 + − × ÷、括号运算", quota: "支持 JSON 路径与 + − × ÷、括号运算" };
  if (valueLabel) valueLabel.textContent = labels[type] || "取值表达式";
  if (valueInput) valueInput.placeholder = placeholders[type] || "data.value";
  if (valueHint) valueHint.textContent = hints[type] || hints.number;
  form.querySelectorAll("[data-dashboard-card-preview]").forEach((preview) => {
    preview.hidden = preview.dataset.dashboardCardPreview !== type;
  });
  const testButton = form.querySelector("[data-dashboard-test-request]");
  if (testButton) testButton.hidden = website || flow;
  const testWorkbench = form.querySelector("[data-dashboard-test-workbench]");
  if (testWorkbench) testWorkbench.hidden = website || flow;
  const previewLabel = form.querySelector("[data-dashboard-preview-label]");
  if (previewLabel) previewLabel.textContent = ({ number: "数值", percentage: "百分比", quota: "额度", website: "网站状态", registry: "镜像版本", flow: "流程" })[type] || "数值";
});

document.addEventListener("change", function (event) {
  const auth = event.target.closest("[data-dashboard-registry-auth]");
  if (!auth) return;
  const credentials = auth.closest("form")?.querySelector("[data-dashboard-registry-credentials]");
  if (!credentials) return;
  credentials.hidden = auth.value !== "basic";
  credentials.querySelectorAll("input").forEach((input) => {
    input.required = auth.value === "basic" && input.name === "registry_username";
  });
});

document.querySelectorAll("[data-dashboard-card-type]:checked").forEach((input) => {
  input.dispatchEvent(new Event("change", { bubbles: true }));
});
document.querySelectorAll("[data-dashboard-registry-auth]").forEach((input) => {
  input.dispatchEvent(new Event("change", { bubbles: true }));
});

document.addEventListener("click", function (event) {
  const tag = event.target.closest("[data-registry-tag]");
  if (!tag) return;
  const image = tag.closest("[data-registry-image]");
  if (!image) return;
  image.querySelectorAll("[data-registry-tag]").forEach((button) => {
    button.setAttribute("aria-pressed", button === tag ? "true" : "false");
  });
	const time = image.querySelector("[data-registry-time]");
	const sizeRow = image.querySelector("[data-registry-size-row]");
	if (time) time.textContent = tag.dataset.timeText || "更新时间 仓库未提供";
	if (sizeRow) {
		sizeRow.textContent = tag.dataset.sizeLabel ? `下载大小（压缩） ${tag.dataset.sizeLabel}` : "";
		sizeRow.hidden = !tag.dataset.sizeLabel;
	}
});

document.addEventListener("input", function (event) {
  const input = event.target.closest("[data-dashboard-slug-input]");
  if (!input) return;
  const preview = input.closest("label")?.querySelector("[data-dashboard-slug-preview]");
  if (!preview) return;
  preview.textContent = "公开后生成不可猜链接";
});

function openDashboardDrawer(drawer) {
	if (!drawer) return;
	clearDashboardDrawerCloseWait(drawer);
	drawer._dashboardReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	drawer.classList.remove("is-closing");
	drawer.classList.add("is-opening");
	drawer.open = true;
	syncDashboardDrawerState();
	// Commit the off-canvas start state, then enter on the next paint.
	drawer.querySelector(".custom-dashboard-drawer")?.getBoundingClientRect();
	window.requestAnimationFrame(() => {
		if (drawer.open && !drawer.classList.contains("is-closing")) drawer.classList.remove("is-opening");
	});
}

function clearDashboardDrawerCloseWait(drawer) {
	if (!drawer) return;
	if (drawer._dashboardCloseTimer) window.clearTimeout(drawer._dashboardCloseTimer);
	drawer._dashboardCloseTimer = null;
	if (drawer._dashboardCloseTransition) {
		const { panel, finish } = drawer._dashboardCloseTransition;
		panel.removeEventListener("transitionend", finish);
		drawer._dashboardCloseTransition = null;
	}
}

function closeDashboardDrawer(drawer, returnFocus = true) {
	if (!drawer?.open || drawer.classList.contains("is-closing")) return;
	clearDashboardDrawerCloseWait(drawer);
  const panel = drawer.querySelector(".custom-dashboard-drawer, .custom-tab-drawer");
	drawer.classList.remove("is-opening");
	drawer.classList.add("is-closing");
	const complete = () => {
		clearDashboardDrawerCloseWait(drawer);
		drawer.open = false;
		drawer.classList.remove("is-closing");
		syncDashboardDrawerState();
		if (returnFocus) {
			const fallback = drawer.querySelector(":scope > summary");
			const target = drawer._dashboardReturnFocus?.isConnected ? drawer._dashboardReturnFocus : fallback;
			target?.focus();
		}
		drawer._dashboardReturnFocus = null;
	};
	if (!panel || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		complete();
		return;
	}
	const finish = (event) => {
		if (event.target !== panel || event.propertyName !== "transform") return;
		complete();
	};
	panel.addEventListener("transitionend", finish);
	drawer._dashboardCloseTransition = { panel, finish };
	// A fallback only covers removed/disabled transitions; normal completion follows CSS.
	drawer._dashboardCloseTimer = window.setTimeout(complete, 600);
}

function syncDashboardDrawerState() {
  document.body.classList.toggle("has-custom-dashboard-drawer", Boolean(document.querySelector("[data-dashboard-drawer][open]")));
}

function openDashboardCardRow(row) {
  const trigger = row?.querySelector("[data-dashboard-card-edit]");
  if (!trigger) return;
  trigger.click();
}

document.addEventListener("click", function (event) {
	const summary = event.target.closest("summary");
	const summaryDrawer = summary?.parentElement;
	if (summaryDrawer?.matches("[data-dashboard-drawer]")) {
		event.preventDefault();
		if (summaryDrawer.classList.contains("is-closing")) openDashboardDrawer(summaryDrawer);
		else if (summaryDrawer.open) closeDashboardDrawer(summaryDrawer);
		else openDashboardDrawer(summaryDrawer);
		return;
	}
	const drawerButton = event.target.closest("[data-dashboard-open-drawer]");
	if (drawerButton) {
		const name = drawerButton.dataset.dashboardOpenDrawer;
		const drawer = document.querySelector(`[data-dashboard-drawer-name="${CSS.escape(name)}"], [data-dashboard-drawer-id="${CSS.escape(name)}"]`);
		openDashboardDrawer(drawer);
		return;
	}
  const deleteButton = event.target.closest("[data-dashboard-delete-open]");
	if (deleteButton) {
		const drawer = document.querySelector("[data-dashboard-delete-drawer]");
		openDashboardDrawer(drawer);
		return;
	}
  const row = event.target.closest("[data-dashboard-card-row]");
  if (!row || event.target.closest("a,button,input,select,textarea,summary,details,form,label")) return;
  openDashboardCardRow(row);
});

document.addEventListener("keydown", function (event) {
  const row = event.target.closest?.("[data-dashboard-card-row]");
  if (!row || event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  openDashboardCardRow(row);
});

document.addEventListener("toggle", function (event) {
  const drawer = event.target.closest?.("[data-dashboard-drawer]");
  if (!drawer) return;
	if (drawer.open && !drawer.classList.contains("is-closing")) {
    document.querySelectorAll("[data-dashboard-drawer][open]").forEach((other) => {
      if (other !== drawer) closeDashboardDrawer(other, false);
    });
    window.requestAnimationFrame(() => {
      const focusTarget = drawer.querySelector(".custom-dashboard-drawer input:not([type=hidden]), .custom-dashboard-drawer button:not([disabled]), .custom-dashboard-drawer a[href]");
      focusTarget?.focus();
    });
  }
  syncDashboardDrawerState();
}, true);

document.addEventListener("click", function (event) {
  const close = event.target.closest("[data-dashboard-drawer-close]");
  if (!close) return;
  const drawer = close.closest("[data-dashboard-drawer]");
  if (!drawer) return;
  event.preventDefault();
  closeDashboardDrawer(drawer);
  syncDashboardDrawerState();
}, true);

document.addEventListener("keydown", function (event) {
  const drawer = document.querySelector("[data-dashboard-drawer][open]");
  if (!drawer) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDashboardDrawer(drawer);
    syncDashboardDrawerState();
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = Array.from(drawer.querySelectorAll(".custom-dashboard-drawer a[href], .custom-dashboard-drawer button:not([disabled]), .custom-dashboard-drawer input:not([disabled]), .custom-dashboard-drawer textarea:not([disabled]), .custom-dashboard-drawer select:not([disabled])")).filter((element) => element.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

document.addEventListener("click", async function (event) {
  const button = event.target.closest("[data-copy-dashboard-url]");
  if (!button) return;
  const label = button.querySelector("[data-copy-dashboard-label]");
  try {
    await window.ScriptBoardCopyText(new URL(button.dataset.copyDashboardUrl, window.location.origin).href);
    if (label) label.textContent = "已复制";
    button.dataset.tooltip = "已复制";
  } catch (_) {
    if (label) label.textContent = "复制失败";
    button.dataset.tooltip = "复制失败";
  }
  window.setTimeout(() => {
    if (label) label.textContent = "复制公开地址";
    button.dataset.tooltip = "复制公开地址";
  }, 1800);
});

syncDashboardDrawerState();

function syncDashboardCardSelection(root) {
  if (!root) return;
  const checkboxes = Array.from(root.querySelectorAll('input[name="selection"]'));
  const selected = checkboxes.filter((checkbox) => checkbox.checked).length;
  const count = root.querySelector("[data-dashboard-selection-count]");
  const submit = root.querySelector("[data-dashboard-selection-submit]");
  if (count) count.textContent = `${selected} 个节点已选择`;
  if (submit) submit.disabled = selected === 0;
}

function dashboardTransferTypeLabel(type) {
  return ({ number: "数值", percentage: "百分比", quota: "额度", website: "网站状态", key_value: "数据" })[type] || "未知类型";
}

async function renderDashboardImportSelection(input) {
  const form = input.closest("[data-dashboard-import-form]");
  const filename = form?.querySelector("[data-dashboard-import-filename]");
  const selection = form?.querySelector("[data-dashboard-import-selection]");
  const selectionPresent = form?.querySelector("[data-dashboard-import-selection-present]");
  const list = form?.querySelector("[data-dashboard-import-card-list]");
  const error = form?.querySelector("[data-dashboard-import-file-error]");
  const file = input.files?.[0];
  if (filename) filename.textContent = file?.name || "选择节点配置文件";
  if (selection) selection.hidden = true;
  if (selectionPresent) selectionPresent.disabled = true;
  if (list) list.replaceChildren();
  if (error) error.hidden = true;
  input.setCustomValidity("");
  if (!file || !form || !selection || !selectionPresent || !list) {
    syncDashboardCardSelection(form);
    return;
  }
  try {
    const bundle = JSON.parse(await file.text());
    const nodes = bundle?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > 100) throw new Error("invalid nodes");
    nodes.forEach((node, index) => {
      const item = document.createElement("label");
      const checkbox = document.createElement("input");
      const text = document.createElement("span");
      const name = document.createElement("strong");
      const type = document.createElement("small");
      checkbox.type = "checkbox";
      checkbox.name = "selection";
      checkbox.value = String(index);
      checkbox.checked = true;
      name.textContent = String(node?.name || `节点 ${index + 1}`);
      type.textContent = dashboardTransferTypeLabel(node?.type);
      text.append(name, type);
      item.append(checkbox, text);
      list.append(item);
    });
    selection.hidden = false;
    selectionPresent.disabled = false;
  } catch (_) {
    input.setCustomValidity("无法读取节点清单，请选择由 ScriptBoard 导出的 JSON 文件。");
    if (error) {
      error.hidden = false;
      const message = error.querySelector("span:last-child");
      if (message) message.textContent = input.validationMessage;
    }
  }
  syncDashboardCardSelection(form);
}

document.addEventListener("change", function (event) {
  const importInput = event.target.closest('[data-dashboard-import-file] input[type="file"]');
  if (importInput) {
    renderDashboardImportSelection(importInput);
    return;
  }
  const selection = event.target.closest('[data-dashboard-card-selection] input[name="selection"]');
  if (selection) syncDashboardCardSelection(selection.closest("[data-dashboard-card-selection]"));
});

document.addEventListener("click", function (event) {
  const control = event.target.closest("[data-dashboard-selection-all],[data-dashboard-selection-none]");
  if (!control) return;
  const root = control.closest("[data-dashboard-card-selection]");
  const checked = control.hasAttribute("data-dashboard-selection-all");
  root?.querySelectorAll('input[name="selection"]').forEach((checkbox) => { checkbox.checked = checked; });
  syncDashboardCardSelection(root);
});

document.querySelectorAll("[data-dashboard-card-selection]").forEach(syncDashboardCardSelection);

function dashboardJSONPath(documentValue, path) {
  const tokens = String(path || "").trim().match(/[^.[\]]+|\[(\d+)\]/g) || [];
  let current = documentValue;
  for (const token of tokens) {
    const key = token[0] === "[" ? Number(token.slice(1, -1)) : token;
    if (current == null || !Object.prototype.hasOwnProperty.call(current, key)) throw new Error("missing");
    current = current[key];
  }
  return current;
}

function dashboardLocaleText(zh, en) {
  return document.documentElement.lang.toLowerCase().startsWith("zh") ? zh : en;
}

function dashboardExpressionValue(documentValue, expressionText) {
  const source = String(expressionText || "").trim();
  if (!/[+*/()\-]/.test(source)) return dashboardJSONPath(documentValue, source);
  const tokens = source.match(/\s*(\d+(?:\.\d+)?|[A-Za-z_$][\w$]*(?:\[\d+\]|\.[A-Za-z_$][\w$]*)*|[()+*/-])\s*/g);
  if (!tokens || tokens.join("").replace(/\s/g, "") !== source.replace(/\s/g, "")) throw new Error("invalid");
  let index = 0;
  const factor = () => {
    const token = tokens[index++]?.trim();
    if (token === "(") { const value = expression(); if (tokens[index++]?.trim() !== ")") throw new Error("invalid"); return value; }
    if (token === "+" || token === "-") { const value = factor(); return token === "-" ? -value : value; }
    const number = Number(token);
    if (token !== "" && Number.isFinite(number)) return number;
    const value = dashboardJSONPath(documentValue, token);
    if (typeof value !== "number") throw new Error("type");
    return value;
  };
  const term = () => { let value = factor(); while (["*", "/"].includes(tokens[index]?.trim())) { const op = tokens[index++].trim(); const right = factor(); value = op === "*" ? value * right : value / right; } return value; };
  const expression = () => { let value = term(); while (["+", "-"].includes(tokens[index]?.trim())) { const op = tokens[index++].trim(); const right = term(); value = op === "+" ? value + right : value - right; } return value; };
  const value = expression();
  if (index !== tokens.length || !Number.isFinite(value)) throw new Error("invalid");
  return value;
}

function dashboardValueType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function updateDashboardTestPreview(form) {
  const panel = form.querySelector("[data-dashboard-test-result]");
  if (!panel?._testDocument) return;
  const expression = form.querySelector('[name="value_path"]')?.value || "";
  try {
    const value = dashboardExpressionValue(panel._testDocument, expression);
    panel.querySelector("[data-dashboard-test-value]").textContent = typeof value === "string" ? value : JSON.stringify(value);
    panel.querySelector("[data-dashboard-test-type]").textContent = dashboardValueType(value);
  } catch (_) {
    panel.querySelector("[data-dashboard-test-value]").textContent = dashboardLocaleText("未匹配", "No match");
    panel.querySelector("[data-dashboard-test-type]").textContent = "—";
  }
}

async function copyDashboardFieldPath(path) {
  await window.ScriptBoardCopyText(path);
}

function renderDashboardJSONTree(root, value, path = "", search = "") {
  root.replaceChildren();
  const append = (parent, current, currentPath, label) => {
    const isContainer = current !== null && typeof current === "object";
    const searchable = `${label} ${currentPath}`.toLowerCase();
    if (search && !searchable.includes(search) && !JSON.stringify(current).toLowerCase().includes(search)) return;
    if (isContainer) {
      const details = document.createElement("details");
      details.open = currentPath.split(/[.[]/).length < 3;
      const summary = document.createElement("summary");
      summary.textContent = `${label} ${Array.isArray(current) ? `[${current.length}]` : `{${Object.keys(current).length}}`}`;
      details.append(summary);
      const children = document.createElement("div");
      Object.entries(current).forEach(([key, child]) => append(children, child, currentPath ? (Array.isArray(current) ? `${currentPath}[${key}]` : `${currentPath}.${key}`) : key, key));
      details.append(children);
      parent.append(details);
      return;
    }
    const row = document.createElement("div");
    row.className = "custom-dashboard-json-leaf";
    const key = document.createElement("code"); key.textContent = label;
    const preview = document.createElement("span"); preview.textContent = typeof current === "string" ? current : JSON.stringify(current);
    const type = document.createElement("small"); type.textContent = dashboardValueType(current);
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "icon-button icon-button--quiet icon-tooltip custom-dashboard-json-copy";
    const copyLabel = dashboardLocaleText(`复制字段路径：${currentPath}`, `Copy field path: ${currentPath}`);
    const copiedLabel = dashboardLocaleText(`已复制：${currentPath}`, `Copied: ${currentPath}`);
    const failedLabel = dashboardLocaleText(`复制失败：${currentPath}`, `Copy failed: ${currentPath}`);
    copy.setAttribute("aria-label", copyLabel);
    copy.dataset.tooltip = copyLabel;
    const renderCopyIcon = (name) => {
      const icon = document.createElement("span");
      icon.dataset.lucide = name;
      icon.setAttribute("aria-hidden", "true");
      copy.replaceChildren(icon);
      window.ScriptBoardRenderIcons?.(copy);
    };
    renderCopyIcon("copy");
    copy.addEventListener("click", async () => {
      window.clearTimeout(copy._dashboardCopyTimer);
      try {
        await copyDashboardFieldPath(currentPath);
        copy.dataset.state = "success";
        copy.setAttribute("aria-label", copiedLabel);
        copy.dataset.tooltip = copiedLabel;
        renderCopyIcon("check");
      } catch (_) {
        copy.dataset.state = "error";
        copy.setAttribute("aria-label", failedLabel);
        copy.dataset.tooltip = failedLabel;
        renderCopyIcon("triangle-alert");
      }
      copy._dashboardCopyTimer = window.setTimeout(() => {
        delete copy.dataset.state;
        copy.setAttribute("aria-label", copyLabel);
        copy.dataset.tooltip = copyLabel;
        renderCopyIcon("copy");
      }, 1800);
    });
    row.append(key, preview, type, copy); parent.append(row);
  };
  append(root, value, path, path || "root");
}

async function testDashboardCardRequest(button) {
  const form = button.form;
  const panel = form?.querySelector("[data-dashboard-test-result]");
  if (!form || !panel || !form.reportValidity()) return;
  button.disabled = true;
  panel.hidden = false;
  panel.querySelector("[data-dashboard-test-summary]").textContent = dashboardLocaleText("正在请求…", "Requesting…");
  try {
    const response = await fetch(button.formAction, { method: "POST", body: new FormData(form), headers: { Accept: "application/json" }, credentials: "same-origin" });
    if (!response.ok) throw new Error(await response.text());
    const result = await response.json();
    const diagnostic = result.diagnostic || {};
    panel.querySelector("[data-dashboard-test-summary]").textContent = result.ok ? dashboardLocaleText("请求成功", "Request succeeded") : (diagnostic.summary || dashboardLocaleText("请求失败", "Request failed"));
    panel.querySelector("[data-dashboard-test-metrics]").textContent = `${diagnostic.httpStatus || "—"} · ${diagnostic.durationMs || 0} ms · ${diagnostic.responseBytes || 0} B · ${diagnostic.contentType || "—"}`;
    panel._testDocument = result.document || null;
    const search = panel.querySelector("[data-dashboard-json-search]");
    const tree = panel.querySelector("[data-dashboard-json-tree]");
    const rerender = () => result.document ? renderDashboardJSONTree(tree, result.document, "", search.value.trim().toLowerCase()) : tree.replaceChildren(document.createTextNode(dashboardLocaleText("当前响应没有可用的 JSON 结构。", "This response has no usable JSON structure.")));
    rerender(); search.oninput = rerender;
    panel.querySelector("[data-dashboard-raw-response]").textContent = result.rawResponse || "";
    panel.querySelector("[data-dashboard-raw-note]").textContent = `${diagnostic.code === "non_json" ? dashboardLocaleText("当前卡片取值要求响应为 JSON。", "This card requires a JSON response.") : ""}${result.rawTruncated ? dashboardLocaleText(" 原始响应已截断至 256 KB。", " The raw response was truncated to 256 KB.") : ""}`.trim();
    const requestInfo = panel.querySelector("[data-dashboard-request-info]"); requestInfo.replaceChildren();
    const entries = [[dashboardLocaleText("地址", "URL"), diagnostic.url || "—"], [dashboardLocaleText("阶段", "Stage"), diagnostic.stage || "—"], ...Object.entries(result.requestHeaders || {}).map(([name, value]) => [`${dashboardLocaleText("请求头", "Header")} · ${name}`, value])];
    entries.forEach(([name, value]) => { const row = document.createElement("div"); const dt = document.createElement("dt"); const dd = document.createElement("dd"); dt.textContent = name; dd.textContent = value; row.append(dt, dd); requestInfo.append(row); });
    updateDashboardTestPreview(form);
  } catch (error) {
    panel.querySelector("[data-dashboard-test-summary]").textContent = String(error.message || error).trim() || dashboardLocaleText("测试请求失败", "Test request failed");
  } finally {
    button.disabled = false;
  }
}

document.addEventListener("click", function (event) {
  const testButton = event.target.closest("[data-dashboard-test-request]");
  if (testButton) { event.preventDefault(); testDashboardCardRequest(testButton); return; }
  const tab = event.target.closest("[data-dashboard-test-tab]");
  if (!tab) return;
  const panel = tab.closest("[data-dashboard-test-result]");
  panel.querySelectorAll("[data-dashboard-test-tab]").forEach((item) => item.setAttribute("aria-pressed", String(item === tab)));
  panel.querySelectorAll("[data-dashboard-test-pane]").forEach((pane) => { pane.hidden = pane.dataset.dashboardTestPane !== tab.dataset.dashboardTestTab; });
});

document.addEventListener("input", function (event) {
  if (event.target.matches('.custom-dashboard-card-form [name="value_path"], .custom-dashboard-form-grid [name="value_path"]')) updateDashboardTestPreview(event.target.form);
});

// 面板操作按钮编辑器：在卡片编辑抽屉中维护 config.actions，序列化到隐藏字段随表单提交。
function dashboardActionEditorElements(editor) {
  return {
    list: editor.querySelector("[data-dashboard-action-list]"),
    template: editor.querySelector("[data-dashboard-action-template]"),
    hidden: editor.querySelector("[data-dashboard-actions-json]"),
  };
}

function syncDashboardActionItemRows(item) {
  const kind = item.querySelector('[data-action-field="kind"]')?.value || "quick_run";
  const confirm = item.querySelector('[data-action-field="confirm"]')?.checked || false;
  item.querySelectorAll("[data-action-quickrun-row]").forEach((row) => { row.hidden = kind !== "quick_run"; });
  item.querySelectorAll("[data-action-browser-row]").forEach((row) => { row.hidden = kind !== "browser_http"; });
  item.querySelectorAll("[data-action-confirm-text-row]").forEach((row) => { row.hidden = !confirm; });
}

function serializeDashboardActions(editor) {
  const { list, hidden } = dashboardActionEditorElements(editor);
  if (!list || !hidden) return;
  const actions = [];
  list.querySelectorAll("[data-dashboard-action-item]").forEach((item) => {
    const read = (name) => item.querySelector(`[data-action-field="${name}"]`)?.value.trim() || "";
    const label = read("label");
    if (!label) return;
    const kind = read("kind") === "browser_http" ? "browser_http" : "quick_run";
    const action = {
      id: item.dataset.actionId || "",
      label,
      kind,
      style: read("style") || "default",
      confirm: Boolean(item.querySelector('[data-action-field="confirm"]')?.checked),
      confirmText: read("confirmText"),
      publicAllowed: Boolean(item.querySelector('[data-action-field="publicAllowed"]')?.checked),
    };
    if (!action.id) action.id = `a${Math.random().toString(36).slice(2, 10)}`;
    if (!action.confirm) action.confirmText = "";
    if (kind === "quick_run") {
      action.quickRunId = read("quickRunId");
    } else {
      action.method = read("method") || "GET";
      action.url = read("url");
      const credential = read("visitorCredential");
      if (credential) action.visitorCredential = credential;
    }
    actions.push(action);
  });
  hidden.value = actions.length ? JSON.stringify(actions) : "";
}

function addDashboardActionItem(editor, action) {
  const { list, template } = dashboardActionEditorElements(editor);
  if (!list || !template) return;
  const item = template.content.firstElementChild.cloneNode(true);
  item.dataset.actionId = action?.id || "";
  const set = (name, value) => {
    const field = item.querySelector(`[data-action-field="${name}"]`);
    if (field) field.value = value ?? "";
  };
  set("label", action?.label);
  set("kind", action?.kind || "quick_run");
  set("style", action?.style || "default");
  set("quickRunId", action?.quickRunId);
  set("method", action?.method || "GET");
  set("url", action?.url);
  set("visitorCredential", action?.visitorCredential);
  set("confirmText", action?.confirmText);
  const confirmField = item.querySelector('[data-action-field="confirm"]');
  if (confirmField) confirmField.checked = Boolean(action?.confirm);
  const publicField = item.querySelector('[data-action-field="publicAllowed"]');
  if (publicField) publicField.checked = Boolean(action?.publicAllowed);
  syncDashboardActionItemRows(item);
  list.append(item);
  // 修复：模板克隆的行在初始扫描之后才插入，需手动渲染其中的 Lucide 图标（删除按钮等）。
  window.ScriptBoardRenderIcons?.(item);
}

function initDashboardActionsEditor(editor) {
  const { hidden } = dashboardActionEditorElements(editor);
  let actions = [];
  try {
    const parsed = JSON.parse(hidden?.value || "[]");
    if (Array.isArray(parsed)) actions = parsed;
  } catch (_) {
    actions = [];
  }
  actions.forEach((action) => addDashboardActionItem(editor, action));
  serializeDashboardActions(editor);
}

document.querySelectorAll("[data-dashboard-actions-editor]").forEach(initDashboardActionsEditor);

document.addEventListener("click", function (event) {
  const add = event.target.closest("[data-dashboard-action-add]");
  if (add) {
    const editor = add.closest("[data-dashboard-actions-editor]");
    if (editor) {
      addDashboardActionItem(editor, null);
      serializeDashboardActions(editor);
    }
    return;
  }
  const remove = event.target.closest("[data-dashboard-action-remove]");
  if (remove) {
    const editor = remove.closest("[data-dashboard-actions-editor]");
    remove.closest("[data-dashboard-action-item]")?.remove();
    if (editor) serializeDashboardActions(editor);
    return;
  }
});

document.addEventListener("input", function (event) {
  const editor = event.target.closest?.("[data-dashboard-actions-editor]");
  if (!editor) return;
  const item = event.target.closest("[data-dashboard-action-item]");
  if (item) syncDashboardActionItemRows(item);
  serializeDashboardActions(editor);
});
document.addEventListener("change", function (event) {
  const editor = event.target.closest?.("[data-dashboard-actions-editor]");
  if (!editor) return;
  const item = event.target.closest("[data-dashboard-action-item]");
  if (item) syncDashboardActionItemRows(item);
  serializeDashboardActions(editor);
});

document.addEventListener("click", async function (event) {
  const button = event.target.closest("[data-copy-dashboard-key]");
  if (!button) return;
  try {
    await window.ScriptBoardCopyText(button.dataset.copyDashboardKey || "");
    button.dataset.tooltip = "已复制";
  } catch (_) {
    button.dataset.tooltip = "复制失败";
  }
});

// 面板操作按钮触发：监控页走登录态端点，公开页带访问密钥走公开端点，浏览器直连由访客浏览器发出。
function dashboardActionStatus(bar, message, runUrl) {
  const status = bar.querySelector("[data-dashboard-action-status]");
  if (!status) return;
  status.hidden = false;
  status.replaceChildren(document.createTextNode(message));
  if (runUrl) {
    const link = document.createElement("a");
    link.href = runUrl;
    link.textContent = dashboardLocaleText("查看运行", "View run");
    status.append(document.createTextNode(" · "), link);
  }
}

function dashboardActionStoredKey(slug) {
  try {
    return window.localStorage.getItem(`sb-dash-key-${slug}`) || "";
  } catch (_) {
    return "";
  }
}

async function triggerDashboardAction(button) {
  const bar = button.closest("[data-dashboard-action-bar]");
  if (!bar) return;
  const confirmText = button.dataset.confirmText;
  if (confirmText && !(await window.ScriptBoardActionDialog({message: confirmText, returnFocus: button, dangerous: button.classList.contains("button--danger")}))) return;
  const kind = button.dataset.kind || "quick_run";
  button.disabled = true;
  try {
    if (kind === "browser_http") {
      const headers = {};
      const credentialHeader = button.dataset.visitorCredential;
      if (credentialHeader) {
        let credential = "";
        try {
          credential = window.localStorage.getItem(`sb-dash-visitor-${bar.dataset.dashboardSlug || "private"}-${bar.dataset.cardId}-${button.dataset.actionId}-${button.dataset.url}`) || "";
        } catch (_) { /* 忽略存储不可用 */ }
        if (!credential) {
          credential = await dashboardVisitorCredential(credentialHeader, button) || "";
          if (!credential) return;
          try {
            window.localStorage.setItem(`sb-dash-visitor-${bar.dataset.dashboardSlug || "private"}-${bar.dataset.cardId}-${button.dataset.actionId}-${button.dataset.url}`, credential);
          } catch (_) { /* 忽略存储不可用 */ }
        }
        headers[credentialHeader] = credential;
      }
      const response = await fetch(button.dataset.url, { method: button.dataset.method || "GET", headers, mode: "cors" });
      dashboardActionStatus(bar, response.ok
        ? dashboardLocaleText(`请求已发送（${response.status}）`, `Request sent (${response.status})`)
        : dashboardLocaleText(`请求失败（${response.status}）`, `Request failed (${response.status})`));
      return;
    }
    const csrfToken = bar.dataset.csrfToken || "";
    const slug = bar.dataset.dashboardSlug || "";
    const payload = new URLSearchParams();
    if (csrfToken) payload.set("csrf_token", csrfToken);
    if (!csrfToken && slug) {
      let key = dashboardActionStoredKey(slug);
      if (!key) {
        const keyRow = bar.querySelector("[data-dashboard-key-row]");
        if (keyRow) {
          keyRow.hidden = false;
          keyRow.querySelector("[data-dashboard-key-input]")?.focus();
        }
        dashboardActionStatus(bar, dashboardLocaleText("请先输入访问密钥", "Enter the access key first"));
        return;
      }
      payload.set("key", key);
    }
    const url = csrfToken
      ? `/config/dashboard-cards/${encodeURIComponent(bar.dataset.cardId)}/actions/${encodeURIComponent(button.dataset.actionId)}/trigger`
      : `/public/dashboard/${encodeURIComponent(slug)}/cards/${encodeURIComponent(bar.dataset.cardId)}/actions/${encodeURIComponent(button.dataset.actionId)}/trigger`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: payload.toString(),
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok) {
      dashboardActionStatus(bar, dashboardLocaleText("已触发", "Triggered"), csrfToken ? result.runUrl : "");
      if (!csrfToken && result.statusUrl && result.runId) await pollDashboardActionStatus(bar, result, payload.get("key"));
    } else if (response.status === 409 && result.retry_with_confirm_overlap) {
      dashboardActionStatus(bar, dashboardLocaleText("已有相同任务在运行，请稍后再试", "An identical run is still active, try again later"));
    } else {
      dashboardActionStatus(bar, dashboardLocaleText("触发失败，请检查访问密钥或稍后再试", "Trigger failed; check the access key or try again later"));
    }
  } catch (_) {
    dashboardActionStatus(bar, dashboardLocaleText("请求失败，请检查网络", "Request failed; check the network"));
  } finally {
    button.disabled = false;
  }
}

document.addEventListener("click", function (event) {
  const trigger = event.target.closest("[data-dashboard-action-trigger]");
  if (trigger) {
    triggerDashboardAction(trigger);
    return;
  }
  const keySave = event.target.closest("[data-dashboard-key-save]");
  if (keySave) {
    const bar = keySave.closest("[data-dashboard-action-bar]");
    const input = bar?.querySelector("[data-dashboard-key-input]");
    const slug = bar?.dataset.dashboardSlug || "";
    const key = input?.value.trim() || "";
    if (bar && slug && key) {
      try {
        window.localStorage.setItem(`sb-dash-key-${slug}`, key);
      } catch (_) { /* 忽略存储不可用 */ }
      bar.querySelector("[data-dashboard-key-row]").hidden = true;
      dashboardActionStatus(bar, dashboardLocaleText("密钥已保存，请再次点击操作按钮", "Key saved; click the action button again"));
    }
  }
});

// 流程卡片：监控页「运行流程」按钮 + SSE 节点状态推进；
// 页面加载时回放最近一次运行快照（运行状态只存内存，刷新后据此重建）。
const dashboardFlowClock = (ms) => new Date(ms).toLocaleTimeString(document.documentElement.lang || undefined, { hour12: false });
const dashboardFlowDuration = (ms) => `${(ms / 1000).toFixed(1)}s`;

function applyDashboardFlowSnapshot(container, view) {
  if (!view || !Array.isArray(view.nodes)) return;
  view.nodes.forEach((node) => {
    const pill = container.querySelector(`[data-flow-node="${CSS.escape(node.id)}"]`);
    if (!pill) return;
    pill.dataset.state = node.status;
    // 有运行 ID 的节点可点击跳转到对应运行记录；无运行 ID（内置节点/未运行）保持纯展示。
    const link = pill.querySelector("[data-flow-node-link]");
    if (link) {
      if (node.runId) {
        link.href = `/history/runs/${encodeURIComponent(node.runId)}`;
        link.title = dashboardLocaleText("查看运行记录", "View run record");
      } else {
        link.removeAttribute("href");
        link.removeAttribute("title");
      }
    }
    // 节点时间信息：运行中显示开始时刻，结束后显示「开始时刻 · 耗时」。
    const duration = pill.querySelector("[data-flow-node-duration]");
    if (duration) {
      const parts = [];
      if (node.startedAtMs > 0) parts.push(node.durationMs > 0 ? dashboardFlowClock(node.startedAtMs) : dashboardLocaleText(`开始于 ${dashboardFlowClock(node.startedAtMs)}`, `Started ${dashboardFlowClock(node.startedAtMs)}`));
      if (node.durationMs > 0) parts.push(dashboardFlowDuration(node.durationMs));
      duration.hidden = !parts.length;
      duration.textContent = parts.join(" · ");
    }
    const message = pill.querySelector("[data-flow-node-message]");
    if (message) {
      message.hidden = !node.message;
      if (node.message) message.textContent = node.message;
    }
  });
  const posts = container.querySelector("[data-dashboard-flow-posts]");
  if (posts) {
    posts.replaceChildren();
    if (Array.isArray(view.posts) && view.posts.length) {
      view.posts.forEach((post) => {
        const row = document.createElement("span");
        row.className = "custom-dashboard-flow__post";
        row.dataset.state = post.status;
        const whenLabel = ({always:dashboardLocaleText("始终","always"),on_success:dashboardLocaleText("成功时","on success"),on_failure:dashboardLocaleText("失败时","on failure")})[post.when] || post.when;
        row.textContent = post.durationMs > 0
          ? `${post.nodeId ? post.nodeId + " / " : ""}${post.name}（${whenLabel}）· ${dashboardFlowDuration(post.durationMs)}`
          : `${post.name}（${whenLabel}）`;
        if (post.message) {
          const note = document.createElement("small");
          note.textContent = post.message;
          row.append(note);
        }
        posts.append(row);
      });
      posts.hidden = false;
    } else {
      posts.hidden = true;
    }
  }
  const status = container.querySelector("[data-dashboard-flow-status]");
  if (!status) return;
  // 结束后在状态行补充整体耗时。
  const total = view.startedAtMs > 0 && view.finishedAtMs > 0 ? ` · ${dashboardFlowDuration(view.finishedAtMs - view.startedAtMs)}` : "";
  if (view.finished && view.status && view.status !== "idle") {
    status.hidden = false;
    status.dataset.state = view.status;
    status.textContent = (view.status === "succeeded"
      ? dashboardLocaleText("流程执行成功", "Flow succeeded")
      : dashboardLocaleText("流程执行失败", "Flow failed")) + total;
  } else if (view.status === "running") {
    status.hidden = false;
    status.dataset.state = "running";
    status.textContent = dashboardLocaleText("流程执行中…", "Flow running…");
  } else {
    status.hidden = true;
  }
}

// 跟踪所有打开的 SSE 订阅，软导航离开页面时由主框架统一关闭。
const dashboardFlowSources = new Set();

function watchDashboardFlow(container) {
  if (container._flowSource) container._flowSource.close();
  const source = new EventSource(`/config/dashboard-cards/${encodeURIComponent(container.dataset.dashboardFlow)}/flow/events`);
  container._flowSource = source;
  dashboardFlowSources.add(source);
  const forget = () => {
    dashboardFlowSources.delete(source);
    if (container._flowSource === source) container._flowSource = null;
  };
  source.addEventListener("flow", (event) => {
    let view = null;
    try {
      view = JSON.parse(event.data);
    } catch (_) {
      return;
    }
    applyDashboardFlowSnapshot(container, view);
    if (view.finished) {
      source.close();
      forget();
      // 运行结束后刷新历史面板与「上次执行」。
      loadDashboardFlowHistory(container);
    }
  });
  source.onerror = () => {
    source.close();
    forget();
  };
}

// 历史记录：上次执行信息 + 晴雨表 + 最近记录列表。
const dashboardFlowStamp = (ms) => {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const dashboardFlowStateText = (state) => state === "succeeded"
  ? dashboardLocaleText("成功", "Succeeded")
  : dashboardLocaleText("失败", "Failed");

function renderDashboardFlowHistory(container, entries) {
  const list = container.querySelector("[data-dashboard-flow-history-list]");
  const bars = container.querySelector("[data-dashboard-flow-bars]");
  const empty = container.querySelector("[data-dashboard-flow-history-empty]");
  const last = container.querySelector("[data-dashboard-flow-last]");
  if (!list || !bars) return;
  list.replaceChildren();
  bars.replaceChildren();
  const valid = entries.filter((entry) => entry && entry.startedAtMs > 0);
  if (empty) empty.hidden = valid.length > 0;
  if (last) {
    // 上次执行：最新一条记录的时间、结果与耗时。
    const latest = valid[0];
    last.hidden = false;
    if (!latest) last.textContent = dashboardLocaleText("尚未执行", "Not run yet");
    if (latest) {
      last.dataset.state = latest.status;
      last.textContent = dashboardLocaleText("上次 ", "Last ") + dashboardFlowStamp(latest.startedAtMs)
        + " · " + dashboardFlowStateText(latest.status)
        + (latest.durationMs > 0 ? " · " + dashboardFlowDuration(latest.durationMs) : "");
    }
  }
  // 晴雨表：左旧右新，高度按相对耗时缩放，tooltip 带时间与结果。
  const maxDuration = Math.max(...valid.map((entry) => entry.durationMs || 0), 1);
  valid.slice().reverse().forEach((entry) => {
    const mark = document.createElement("span");
    mark.className = "custom-dashboard-flow__bar-mark";
    mark.dataset.state = entry.status;
    const ratio = entry.durationMs > 0 ? Math.max(entry.durationMs / maxDuration, 0.25) : 0.25;
    mark.style.height = `${Math.round(ratio * 100)}%`;
    mark.title = `${dashboardFlowStamp(entry.startedAtMs)} · ${dashboardFlowStateText(entry.status)}${entry.durationMs > 0 ? ` · ${dashboardFlowDuration(entry.durationMs)}` : ""}`;
    bars.append(mark);
  });
  valid.forEach((entry) => {
    const row = document.createElement("li");
    row.dataset.state = entry.status;
    const dot = document.createElement("i");
    dot.setAttribute("aria-hidden", "true");
    const time = document.createElement("time");
    time.textContent = dashboardFlowStamp(entry.startedAtMs);
    const state = document.createElement("span");
    state.textContent = dashboardFlowStateText(entry.status) + (entry.durationMs > 0 ? ` · ${dashboardFlowDuration(entry.durationMs)}` : "");
    row.append(dot, time, state);
    if (entry.triggeredBy) {
      const actor = document.createElement("span");
      actor.className = "custom-dashboard-flow__history-actor";
      actor.textContent = entry.triggeredBy;
      row.append(actor);
    }
    list.append(row);
  });
}

async function loadDashboardFlowHistory(container) {
  try {
    const response = await fetch(`/config/dashboard-cards/${encodeURIComponent(container.dataset.dashboardFlow)}/flow/history`, { cache: "no-store" });
    if (!response.ok) return;
    const payload = await response.json().catch(() => ({}));
    renderDashboardFlowHistory(container, Array.isArray(payload.entries) ? payload.entries : []);
  } catch (_) { /* 历史加载失败不影响主状态 */ }
}

// 主框架 initPage 在软导航后调用 init 重建订阅，cleanupPage 调用 cleanup 关闭订阅。
window.ScriptBoardDashboardFlows = {
  init(root) {
    root.querySelectorAll("[data-dashboard-flow]").forEach((container) => {
      watchDashboardFlow(container);
      loadDashboardFlowHistory(container);
    });
  },
  cleanup() {
    dashboardFlowSources.forEach((source) => source.close());
    dashboardFlowSources.clear();
  },
};

if (document.body.classList.contains("custom-dashboard-monitor")) {
  window.ScriptBoardDashboardFlows.init(document);
}

document.addEventListener("click", async function (event) {
  // 历史图标按钮：开关历史面板并在打开时加载记录；点击面板外部时关闭。
  const historyButton = event.target.closest("[data-dashboard-flow-history]");
  if (historyButton) {
    const container = historyButton.closest("[data-dashboard-flow]");
    const panel = container?.querySelector("[data-dashboard-flow-history-panel]");
    if (panel) {
      panel.hidden = !panel.hidden;
      if (!panel.hidden) loadDashboardFlowHistory(container);
    }
    return;
  }
  if (!event.target.closest("[data-dashboard-flow-history-panel]")) {
    document.querySelectorAll("[data-dashboard-flow-history-panel]:not([hidden])").forEach((panel) => { panel.hidden = true; });
  }
  const button = event.target.closest("[data-dashboard-flow-run]");
  if (!button) return;
  const container = button.closest("[data-dashboard-flow]");
  if (!container) return;
  if (container.dataset.flowConfirm && !(await window.ScriptBoardActionDialog({message: dashboardLocaleText("流程包含需要确认的节点，确定运行？", "This flow contains nodes marked for confirmation. Run it?"), returnFocus: button}))) return;
  const status = container.querySelector("[data-dashboard-flow-status]");
  const show = (state, text) => {
    if (!status) return;
    status.hidden = false;
    status.dataset.state = state;
    status.textContent = text;
  };
  button.disabled = true;
  try {
    const response = await fetch(`/config/dashboard-cards/${encodeURIComponent(container.dataset.dashboardFlow)}/flow/run`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf_token: container.dataset.csrfToken || "" }).toString(),
    });
    if (response.ok) {
      watchDashboardFlow(container);
    } else if (response.status === 409) {
      // 已有运行：转为关注当前这次运行的推送。
      show("running", dashboardLocaleText("已有流程正在运行", "A flow run is already active"));
      watchDashboardFlow(container);
    } else {
      show("failed", dashboardLocaleText("无法启动流程", "Unable to start the flow"));
    }
  } catch (_) {
    show("failed", dashboardLocaleText("请求失败，请检查网络", "Request failed; check the network"));
  } finally {
    button.disabled = false;
  }
});

(() => {
  const decodeBase64URL = (value) => {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  };
  const encodeBase64URL = (value) => {
    if (value == null) return null;
    const bytes = new Uint8Array(value);
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const decodePublicKey = (wrapper) => {
    const options = structuredClone(wrapper.publicKey || wrapper);
    options.challenge = decodeBase64URL(options.challenge);
    if (options.user?.id) options.user.id = decodeBase64URL(options.user.id);
    ["allowCredentials", "excludeCredentials"].forEach((field) => {
      if (Array.isArray(options[field])) options[field].forEach((item) => { item.id = decodeBase64URL(item.id); });
    });
    return options;
  };
  const credentialJSON = (credential) => {
    const response = {
      clientDataJSON: encodeBase64URL(credential.response.clientDataJSON)
    };
    if (credential.response.attestationObject) {
      response.attestationObject = encodeBase64URL(credential.response.attestationObject);
      response.transports = credential.response.getTransports?.() || [];
    } else {
      response.authenticatorData = encodeBase64URL(credential.response.authenticatorData);
      response.signature = encodeBase64URL(credential.response.signature);
      response.userHandle = encodeBase64URL(credential.response.userHandle);
    }
    return {
      id: credential.id,
      rawId: encodeBase64URL(credential.rawId),
      type: credential.type,
      authenticatorAttachment: credential.authenticatorAttachment,
      clientExtensionResults: credential.getClientExtensionResults(),
      response
    };
  };

  let activeInlineStepUp = null;
  const closeInlineStepUp = (verified) => {
    if (!activeInlineStepUp) return;
    const state = activeInlineStepUp;
    activeInlineStepUp = null;
    if (state.dialog.open) state.dialog.close();
    state.dialog.remove();
    state.resolve(Boolean(verified));
    if (!verified && state.returnFocus instanceof HTMLElement && state.returnFocus.isConnected) {
      requestAnimationFrame(() => state.returnFocus.focus({ preventScroll: true }));
    }
  };

  window.ScriptBoardShowStepUp = (challenge, returnFocus) => {
    closeInlineStepUp(false);
    const words = window.ScriptBoardWords?.() || {};
    return new Promise(resolve => {
      const dialog = document.createElement("dialog");
      dialog.className = "action-dialog step-up-dialog";
      dialog.setAttribute("aria-labelledby", "inline-step-up-title");
      dialog.setAttribute("aria-describedby", "inline-step-up-description");

      const sheet = document.createElement("section");
      sheet.className = "action-dialog__sheet step-up-dialog__sheet";
      const header = document.createElement("header");
      const mark = document.createElement("span");
      mark.className = "action-dialog__mark";
      mark.innerHTML = '<span data-lucide="shield-check" aria-hidden="true"></span>';
      const heading = document.createElement("div");
      const title = document.createElement("h2");
      title.id = "inline-step-up-title";
      title.textContent = challenge.title || words.stepUpTitle;
      const description = document.createElement("p");
      description.id = "inline-step-up-description";
      description.textContent = challenge.description || words.stepUpDescription;
      heading.append(title, description);
      const close = document.createElement("button");
      close.className = "icon-button icon-button--quiet";
      close.type = "button";
      close.setAttribute("aria-label", words.confirmCancel || "Cancel");
      close.innerHTML = '<span data-lucide="x" aria-hidden="true"></span>';
      header.append(mark, heading, close);

      const form = document.createElement("form");
      form.className = "step-up-dialog__form";
      const error = document.createElement("p");
      error.className = "page-error";
      error.setAttribute("role", "alert");
      error.hidden = true;
      form.append(error);

      let input = null;
      if (challenge.method === "second_factor" && challenge.mfa_enabled) {
        const label = document.createElement("label");
        label.append(document.createTextNode(words.stepUpCode || "Security code"));
        input = document.createElement("input");
        input.name = "mfa_code";
        input.inputMode = "numeric";
        input.autocomplete = "one-time-code";
        input.maxLength = 64;
        input.required = !challenge.passkey_enabled;
        const hint = document.createElement("small");
        hint.textContent = words.stepUpCodeHint || "";
        label.append(input, hint);
        form.append(label);
      } else if (challenge.method === "password") {
        const label = document.createElement("label");
        label.append(document.createTextNode(words.stepUpPassword || "Current password"));
        input = document.createElement("input");
        input.name = "current_password";
        input.type = "password";
        input.autocomplete = "current-password";
        input.required = true;
        label.append(input);
        form.append(label);
      }

      const footer = document.createElement("footer");
      const cancel = document.createElement("button");
      cancel.className = "button button--quiet";
      cancel.type = "button";
      cancel.textContent = words.confirmCancel || "Cancel";
      footer.append(cancel);
      let submit = null;
      if (challenge.method === "password" || challenge.mfa_enabled) {
        submit = document.createElement("button");
        submit.className = "button button--primary";
        submit.type = "submit";
        submit.textContent = words.stepUpContinue || "Verify and continue";
        footer.append(submit);
      }
      let passkey = null;
      if (challenge.method === "second_factor" && challenge.passkey_enabled) {
        passkey = document.createElement("button");
        passkey.className = challenge.mfa_enabled ? "button" : "button button--primary";
        passkey.type = "button";
        passkey.innerHTML = '<span data-lucide="key-round" aria-hidden="true"></span>';
        passkey.append(document.createTextNode(words.stepUpUsePasskey || "Use passkey"));
        footer.append(passkey);
      }
      form.append(footer);
      sheet.append(header, form);
      dialog.append(sheet);
      document.body.append(dialog);
      window.ScriptBoardRenderIcons?.(dialog);

      const setBusy = busy => {
        form.setAttribute("aria-busy", String(busy));
        if (submit) submit.disabled = busy;
        if (passkey) passkey.disabled = busy;
        close.disabled = busy;
        cancel.disabled = busy;
      };
      const verify = async values => {
        setBusy(true);
        error.hidden = true;
        const body = new URLSearchParams({ csrf_token: challenge.csrf_token || "", ...values });
        try {
          const response = await fetch("/auth/step-up", {
            method: "POST", body, credentials: "same-origin",
            headers: { "Accept": "application/json", "X-ScriptBoard-Step-Up": "dialog" },
          });
          if (response.ok) { closeInlineStepUp(true); return true; }
          let payload = null;
          try { payload = await response.json(); } catch { /* use localized fallback */ }
          error.textContent = payload?.error || words.stepUpUnavailable;
          error.hidden = false;
          error.focus();
        } catch {
          error.textContent = words.stepUpUnavailable;
          error.hidden = false;
          error.focus();
        } finally {
          if (activeInlineStepUp) setBusy(false);
        }
        return false;
      };

      form.addEventListener("submit", event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        verify(challenge.method === "password" ? { current_password: input?.value || "" } : { mfa_code: input?.value || "" });
      });
      passkey?.addEventListener("click", async () => {
        if (!window.PublicKeyCredential) {
          error.textContent = words.stepUpUnavailable;
          error.hidden = false;
          return;
        }
        setBusy(true);
        error.hidden = true;
        try {
          const optionsResponse = await fetch("/auth/passkey/step-up/options", {
            method: "POST", credentials: "same-origin", headers: { "X-CSRF-Token": challenge.csrf_token || "" },
          });
          if (!optionsResponse.ok) throw new Error(await optionsResponse.text());
          const options = await optionsResponse.json();
          const credential = await navigator.credentials.get({ publicKey: decodePublicKey(options.options) });
          await verify({ passkey_ceremony: options.ceremony_id, passkey_response: JSON.stringify(credentialJSON(credential)) });
        } catch (passkeyError) {
          error.textContent = messageFor(passkeyError);
          error.hidden = false;
          if (activeInlineStepUp) setBusy(false);
        }
      });
      close.addEventListener("click", () => closeInlineStepUp(false));
      cancel.addEventListener("click", () => closeInlineStepUp(false));
      dialog.addEventListener("cancel", event => { event.preventDefault(); closeInlineStepUp(false); });
      dialog.addEventListener("click", event => { if (event.target === dialog) closeInlineStepUp(false); });
      activeInlineStepUp = { dialog, resolve, returnFocus };
      dialog.showModal();
      (input || passkey || close).focus();
    });
  };

  const messageFor = (error) => error?.name === "NotAllowedError"
    ? (document.documentElement.lang === "zh-CN" ? "认证器未确认操作或请求已取消。" : "The authenticator did not confirm the operation or the request was cancelled.")
    : (error?.message || (document.documentElement.lang === "zh-CN" ? "通行密钥操作失败。" : "The passkey operation failed."));

  document.addEventListener("click", async (event) => {
    const loginButton = event.target.closest("[data-passkey-login]");
    if (loginButton) {
      const form = loginButton.closest("form");
      if (!window.PublicKeyCredential || !form?.reportValidity()) return;
      loginButton.disabled = true;
      try {
        const body = new URLSearchParams({
          csrf_token: form.elements.csrf_token.value
        });
        const response = await fetch("/auth/passkey/options", { method: "POST", body, credentials: "same-origin" });
        if (!response.ok) throw new Error(await response.text());
        const challenge = await response.json();
        const credential = await navigator.credentials.get({ publicKey: decodePublicKey(challenge.options) });
        form.elements.passkey_ceremony.value = challenge.ceremony_id;
        form.elements.passkey_response.value = JSON.stringify(credentialJSON(credential));
        form.requestSubmit(form.querySelector('button[type="submit"]'));
      } catch (error) {
        const box = document.querySelector("[data-login-error]");
        if (box) {
          box.hidden = false;
          const message = box.querySelector("[data-login-error-message]");
          if (message) message.textContent = messageFor(error);
        }
      } finally {
        loginButton.disabled = false;
      }
      return;
    }

    const stepButton = event.target.closest("[data-passkey-step-up]");
    if (stepButton) {
      const form = stepButton.closest("form");
      if (!window.PublicKeyCredential || !form?.reportValidity()) return;
      stepButton.disabled = true;
      try {
        const response = await fetch("/auth/passkey/step-up/options", {
          method: "POST", credentials: "same-origin", headers: { "X-CSRF-Token": form.elements.csrf_token.value }
        });
        if (!response.ok) throw new Error(await response.text());
        const challenge = await response.json();
        const credential = await navigator.credentials.get({ publicKey: decodePublicKey(challenge.options) });
        form.elements.passkey_ceremony.value = challenge.ceremony_id;
        form.elements.passkey_response.value = JSON.stringify(credentialJSON(credential));
        form.requestSubmit(form.querySelector('button[type="submit"]'));
      } catch (error) {
        const box = form.closest("[data-task-page]")?.querySelector(".page-error") || document.createElement("p");
        box.className = "page-error";
        box.setAttribute("role", "alert");
        box.textContent = messageFor(error);
        if (!box.isConnected) form.before(box);
      } finally {
        stepButton.disabled = false;
      }
      return;
    }

    const registerButton = event.target.closest("[data-passkey-register]");
    if (!registerButton) return;
    const root = registerButton.closest("[data-passkey-registration]");
    const errorBox = root?.querySelector("[data-passkey-error]");
    if (!window.PublicKeyCredential || !root) return;
    registerButton.disabled = true;
    if (errorBox) errorBox.hidden = true;
    try {
      const headers = { "X-CSRF-Token": root.dataset.csrf, "Content-Type": "application/json" };
	  const optionResponse = await window.ScriptBoardFetchWithStepUp(root.dataset.optionsUrl, { method: "POST", credentials: "same-origin", headers }, registerButton);
      if (!optionResponse.ok) throw new Error(await optionResponse.text());
      const challenge = await optionResponse.json();
      const credential = await navigator.credentials.create({ publicKey: decodePublicKey(challenge.options) });
	  const finishResponse = await window.ScriptBoardFetchWithStepUp(root.dataset.finishUrl, {
        method: "POST", credentials: "same-origin", headers,
        body: JSON.stringify({ ceremony_id: challenge.ceremony_id, name: root.querySelector('[name="passkey_name"]')?.value || "Passkey", credential: credentialJSON(credential) })
	  }, registerButton);
      if (!finishResponse.ok) throw new Error(await finishResponse.text());
      location.assign("/login");
    } catch (error) {
	  if (window.ScriptBoardStepUpCancelled?.(error)) return;
      if (errorBox) {
        errorBox.hidden = false;
        errorBox.textContent = messageFor(error);
      }
    } finally {
      registerButton.disabled = false;
    }
  });
})();

(() => {
	const syncMode = (select) => {
		const fields = select.closest("form")?.querySelector("[data-custom-tab-key-fields]");
		if (!fields) return;
		fields.hidden = select.value !== "key";
		fields.querySelectorAll("input").forEach((input) => {
			if (input.name === "key_name") input.required = select.value === "key";
		});
	};
	document.querySelectorAll("[data-custom-tab-mode]").forEach(syncMode);
	document.addEventListener("change", (event) => {
		const select = event.target.closest?.("[data-custom-tab-mode]");
		if (select) syncMode(select);
	});

  const root = document.querySelector("[data-custom-tab-frame]");
  const frame = root?.querySelector("[data-custom-tab-iframe]");
	const refresh = root?.querySelector("[data-custom-tab-refresh]");
	if (!root || !frame) return;
  let delivered = false;
	let challenge = null;
	refresh?.addEventListener("click", () => {
		delivered = false;
		challenge = null;
		const source = frame.getAttribute("src");
		if (source) frame.setAttribute("src", source);
	});
	if (root.dataset.credentialMode !== "key") return;
	frame.addEventListener("load", async () => {
		try {
			const body = new URLSearchParams({ csrf_token: root.dataset.csrfToken });
			const response = await fetch(root.dataset.challengeEndpoint, { method: "POST", credentials: "same-origin", body });
			if (!response.ok) return;
			challenge = await response.json();
			frame.contentWindow.postMessage(challenge, root.dataset.targetOrigin);
		} catch (_) {
			challenge = null;
		}
	});
  window.addEventListener("message", async (event) => {
    if (delivered || event.source !== frame.contentWindow || event.origin !== root.dataset.targetOrigin) return;
		if (!challenge || event.data?.type !== "scriptboard.custom-tab.ready" || event.data?.version !== 1 || event.data?.tabId !== root.dataset.tabId || event.data?.nonce !== challenge.nonce) return;
    try {
			const body = new URLSearchParams({ csrf_token: root.dataset.csrfToken, nonce: challenge.nonce });
			const response = await fetch(root.dataset.deliveryEndpoint, { method: "POST", credentials: "same-origin", body });
      if (!response.ok) return;
			let credential = await response.json();
      delivered = true;
      frame.contentWindow.postMessage(credential, root.dataset.targetOrigin);
			credential = null;
			challenge = null;
    } catch (_) {
			challenge = null;
    }
  });
})();

// 快捷执行参数定义编辑器：动态行维护执行参数，提交前序列化到隐藏字段 params_json。
function quickrunParamEditorElements(editor) {
  return {
    list: editor.querySelector("[data-quickrun-param-list]"),
    template: editor.querySelector("[data-quickrun-param-template]"),
    hidden: editor.querySelector("[data-quickrun-params-json]"),
  };
}

function syncQuickrunParamItemRows(item) {
  const type = item.querySelector('[data-param-field="type"]')?.value || "string";
  item.querySelectorAll("[data-quickrun-param-options-row]").forEach((row) => {
    row.hidden = type !== "enum";
    row.querySelectorAll("input").forEach((input) => { input.disabled = type !== "enum"; });
  });
}

function serializeQuickrunParams(editor) {
  const { list, hidden } = quickrunParamEditorElements(editor);
  if (!list || !hidden) return;
  const params = [];
  list.querySelectorAll("[data-quickrun-param-item]").forEach((item) => {
    const read = (name) => item.querySelector(`[data-param-field="${name}"]`)?.value.trim() || "";
    const name = read("name");
    if (!name) return;
    const type = ["string", "number", "boolean", "enum"].includes(read("type")) ? read("type") : "string";
    // 键序与空值省略对齐后端 json.Marshal，未改动时序列化结果不变，不空推 revision。
    const param = { name };
    const label = read("label");
    if (label) param.label = label;
    param.type = type;
    if (item.querySelector('[data-param-field="required"]')?.checked) param.required = true;
    const defaultValue = read("default");
    if (defaultValue) param.default = defaultValue;
    if (type === "enum") {
      // 枚举选项输入为逗号分隔，序列化时拆成数组。
      const options = read("options").split(",").map((option) => option.trim()).filter(Boolean);
      if (options.length) param.options = options;
    }
    params.push(param);
  });
  hidden.value = params.length ? JSON.stringify(params) : "";
}

function addQuickrunParamItem(editor, param) {
  const { list, template } = quickrunParamEditorElements(editor);
  if (!list || !template) return;
  const item = template.content.firstElementChild.cloneNode(true);
  const set = (name, value) => {
    const field = item.querySelector(`[data-param-field="${name}"]`);
    if (field) field.value = value ?? "";
  };
  set("name", param?.name);
  set("label", param?.label);
  set("type", param?.type || "string");
  set("default", param?.default);
  // 数组选项回填为逗号分隔输入。
  set("options", Array.isArray(param?.options) ? param.options.join(", ") : "");
  const requiredField = item.querySelector('[data-param-field="required"]');
  if (requiredField) requiredField.checked = Boolean(param?.required);
  syncQuickrunParamItemRows(item);
  list.append(item);
  // 修复：模板克隆的行在初始扫描之后才插入，需手动渲染其中的 Lucide 图标（删除按钮等）。
  window.ScriptBoardRenderIcons?.(item);
}

function initQuickrunParamsEditor(editor) {
  const { hidden } = quickrunParamEditorElements(editor);
  let params = [];
  try {
    const parsed = JSON.parse(hidden?.value || "[]");
    if (Array.isArray(parsed)) params = parsed;
  } catch (_) {
    params = [];
  }
  params.forEach((param) => addQuickrunParamItem(editor, param));
  serializeQuickrunParams(editor);
}

document.querySelectorAll("[data-quickrun-params-editor]").forEach(initQuickrunParamsEditor);

document.addEventListener("click", function (event) {
  const add = event.target.closest("[data-quickrun-param-add]");
  if (add) {
    const editor = add.closest("[data-quickrun-params-editor]");
    if (editor) {
      addQuickrunParamItem(editor, null);
      serializeQuickrunParams(editor);
    }
    return;
  }
  const remove = event.target.closest("[data-quickrun-param-remove]");
  if (remove) {
    const editor = remove.closest("[data-quickrun-params-editor]");
    remove.closest("[data-quickrun-param-item]")?.remove();
    if (editor) serializeQuickrunParams(editor);
    return;
  }
});

document.addEventListener("input", function (event) {
  const editor = event.target.closest?.("[data-quickrun-params-editor]");
  if (!editor) return;
  serializeQuickrunParams(editor);
});
document.addEventListener("change", function (event) {
  const editor = event.target.closest?.("[data-quickrun-params-editor]");
  if (!editor) return;
  const item = event.target.closest("[data-quickrun-param-item]");
  if (item) syncQuickrunParamItemRows(item);
  serializeQuickrunParams(editor);
});

// 复制快捷执行 ID：菜单按钮改文案反馈，编辑页图标按钮改 tooltip。
document.addEventListener("click", async function (event) {
  const button = event.target.closest("[data-copy-quick-run-id]");
  if (!button) return;
  const label = button.querySelector("[data-copy-quick-run-label]");
  const apply = (text) => {
    if (label) { label.textContent = text; } else { button.dataset.tooltip = text; }
  };
  try {
    await window.ScriptBoardCopyText(button.dataset.copyQuickRunId || "");
    apply(button.dataset.copiedLabel || "已复制");
  } catch (_) {
    apply(button.dataset.copyFailedLabel || "复制失败");
  }
  window.setTimeout(() => apply(button.dataset.copyLabel || "复制 ID"), 1800);
});

async function pollDashboardActionStatus(bar, result, key) {
 const token = Symbol(); bar.dashboardPollToken = token;
 const terminal = new Set(["succeeded", "failed", "stopped", "timed_out", "disconnected"]);
 while (bar.isConnected && bar.dashboardPollToken === token) {
  const body = new URLSearchParams({ key, run_id: result.runId });
  const response = await fetch(result.statusUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!response.ok) { dashboardActionStatus(bar, dashboardLocaleText("无法读取运行状态，请检查访问密钥", "Unable to read run status; check the access key")); return; }
  const current = await response.json();
  const labels = {succeeded:["执行成功","Succeeded"],failed:["执行失败","Failed"],stopped:["已停止","Stopped"],timed_out:["执行超时","Timed out"],disconnected:["运行连接已断开","Disconnected"]};
  dashboardActionStatus(bar, dashboardLocaleText(...(labels[current.status] || ["正在执行","Running"])));
  if (terminal.has(current.status)) return;
  await new Promise(resolve => setTimeout(resolve, 4000));
 }
}

async function dashboardVisitorCredential(header, button) {
 const label = document.createElement("label");label.textContent=header;
 const input = document.createElement("input");input.type="password";input.autocomplete="off";input.required=true;label.append(input);
 const accepted=await window.ScriptBoardActionDialog({message:dashboardLocaleText("凭据仅保存在当前浏览器", "Credentials stay in this browser"),content:label,initialFocus:input,returnFocus:button,validate:()=>input.reportValidity()});
 return accepted?input.value:"";
}

(() => {
  const initialized = new WeakSet();
  const states = new Map();
  const storageKey = id => `scriptboard.registry.tree.${id}`;

  function remember(tree) {
    const open = Array.from(tree.querySelectorAll("details[data-registry-namespace][open]"), node => node.dataset.registryNamespace);
    states.set(tree.dataset.registryTree, open);
    try { sessionStorage.setItem(storageKey(tree.dataset.registryTree), JSON.stringify(open)); } catch (_) {}
  }

  function initialize(tree) {
    if (initialized.has(tree)) return;
    initialized.add(tree);
    const id = tree.dataset.registryTree;
    let open = states.get(id);
    if (!open) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey(id)));
        if (Array.isArray(saved) && saved.every(path => typeof path === "string")) open = saved;
      } catch (_) {}
    }
    // 筛选切换恢复已有展开状态，再次点击仅切换当前节点，子节点状态保持独立。
    if (open) {
      const expanded = new Set(open);
      tree.querySelectorAll("details[data-registry-namespace]").forEach(node => { node.open = expanded.has(node.dataset.registryNamespace); });
    }
    remember(tree);
  }

  document.addEventListener("click", event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const tree = event.target.closest?.("[data-registry-tree]");
    if (!tree) return;
    initialize(tree);
    const summary = event.target.closest("summary");
    const link = summary?.querySelector(":scope > a") || event.target.closest("a");
    if (!link) return;
    remember(tree);
    if (link.getAttribute("aria-current") === "page") {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (summary) {
        const node = summary.parentElement;
        node.open = !node.open;
        remember(tree);
      }
      return;
    }
    if (summary && !link.contains(event.target)) {
      // 展开标记首次点击也先选择节点，交给现有导航更新镜像列表。
      event.preventDefault();
      event.stopImmediatePropagation();
      link.click();
    }
  }, true);

  document.addEventListener("toggle", event => {
    if (!event.target.matches?.("details[data-registry-namespace]")) return;
    const tree = event.target.closest("[data-registry-tree]");
    if (tree?.isConnected) remember(tree);
  }, true);

  document.querySelectorAll("[data-registry-tree]").forEach(initialize);
  // 局部导航会替换工作区；在绘制前恢复新树，避免筛选触发展开动画。
  new MutationObserver(records => {
    records.forEach(record => record.addedNodes.forEach(node => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches("[data-registry-tree]")) initialize(node);
      node.querySelectorAll("[data-registry-tree]").forEach(initialize);
    }));
  }).observe(document.body, { childList: true, subtree: true });
})();

(() => {
  const drafts = new Map();
  const activeReads = new Map();
  let active = 0;
  const queue = [];
  const text = (tag, value) => { const node = document.createElement(tag); node.textContent = value; return node; };
  const bytes = value => { const units = ["B", "KiB", "MiB", "GiB", "TiB"]; let i = 0; while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; } return `${value.toFixed(i ? 1 : 0)} ${units[i]}`; };
  function selection(form) {
    if (!form) return;
    const inputs = [...form.querySelectorAll('input[name="repositories"]:not(:disabled)')];
    const count = inputs.filter(input => input.checked).length;
    const all = form.querySelector('[data-registry-select-all]');
    if (all) { all.checked = inputs.length > 0 && count === inputs.length; all.indeterminate = count > 0 && count < inputs.length; all.disabled = !inputs.length; }
    const counter = form.querySelector('[data-registry-selected]');
    if (counter) counter.textContent = `${counter.dataset.label} ${count}`;
    const preview = form.querySelector('[data-registry-preview]'); if (preview) preview.disabled = count === 0;
    const clear = form.querySelector('[data-registry-clear]'); if (clear) clear.disabled = count === 0;
  }
  function auth(form) {
    const anonymous = form.elements.auth_mode.value === 'anonymous';
    const credentials = form.querySelector('[data-registry-credentials]'); credentials.hidden = anonymous;
    credentials.querySelectorAll('input').forEach(input => { input.disabled = anonymous; });
    form.querySelector('[data-registry-anonymous]').hidden = !anonymous;
    // Hide an irrelevant TLS control without discarding its stored choice.
    form.querySelector('[data-registry-tls]').hidden = !form.elements.endpoint.value.trim().toLowerCase().startsWith('https:');
  }
  const draftKey = form => form.dataset.registryDraft + ':' + [...form.querySelectorAll('input[type="hidden"]:not([name="csrf_token"])')].map(input => `${input.name}=${input.value}`).join('&');
  const draftFields = form => [...form.querySelectorAll('input:not([type="password"]):not([type="hidden"]):not([name="confirmation"]),select')];
  document.addEventListener('input', event => {
    const form = event.target.closest('form');
    if (form?.matches('[data-registry-auth]')) auth(form);
    if (form?.matches('[data-registry-draft]')) drafts.set(draftKey(form), draftFields(form).map(input => ({name: input.name, value: input.value, checked: input.checked})));
  });
  document.addEventListener('change', event => {
    const form = event.target.closest('form');
    if (form?.matches('[data-registry-auth]')) auth(form);
    if (!form?.matches('[data-registry-selection]')) return;
    if (event.target.matches('[data-registry-select-all]')) form.querySelectorAll('input[name="repositories"]:not(:disabled)').forEach(input => { input.checked = event.target.checked; });
    selection(form);
  });
  document.addEventListener('submit', event => { const form = event.target; if (form.matches('[data-registry-draft]')) drafts.delete(draftKey(form)); });
  document.addEventListener('click', async event => {
    const clear = event.target.closest('[data-registry-clear]');
    if (clear) { const form = clear.closest('form'); form.querySelectorAll('input[name="repositories"]').forEach(input => {input.checked=false;}); selection(form); }
    const button = event.target.closest('[data-registry-copy]'); if (!button) return;
    const original = button.textContent; button.disabled = true;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(button.dataset.registryCopy);
      else { const field=document.createElement('textarea');field.value=button.dataset.registryCopy;field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();const ok=document.execCommand('copy');field.remove();button.focus();if(!ok)throw Error('copy'); }
      button.textContent = button.dataset.copied;
    } catch { button.textContent = button.dataset.failed; }
    button.setAttribute('aria-live','polite'); setTimeout(()=>{button.textContent=original;button.disabled=false;},2000);
  });
  async function read(row) {
    const tags=row.querySelector('[data-registry-tags]');const latest=row.querySelector('[data-registry-latest]');
    const controller=new AbortController();activeReads.set(row,controller);const timer=setTimeout(()=>controller.abort(),90000);
    try {
      const response=await fetch(row.dataset.registrySummary,{headers:{Accept:'application/json'},signal:controller.signal});
      const payload=await response.json();if(!response.ok)throw Error(payload.error || row.dataset.failed);
      const items=payload || [];if(!row.isConnected)return;
      const countNode=text('strong',String(items.length));countNode.className='registry-tag-count';countNode.dataset.label=row.dataset.tagLabel;
      tags.replaceChildren(countNode,text('small',items.length?items.slice(0,3).map(a=>a.Tag).join(', ')+(items.length>3?` +${items.length-3}`:''):row.dataset.empty));
      latest.replaceChildren();if(!items.length){latest.textContent='—';const checkbox=row.querySelector('input[name="repositories"]');if(checkbox){checkbox.checked=false;checkbox.disabled=true;}selection(row.closest('form'));return;}
      const known=items.filter(a=>a.Created&&!a.Created.startsWith('0001-')).sort((a,b)=>Date.parse(b.Created)-Date.parse(a.Created));const item=known[0]||items[0];
      latest.append(text('strong',item.Tag),text('small',`${row.dataset.createdLabel}: ${known.length?new Date(item.Created).toLocaleString(document.documentElement.lang):row.dataset.unknown}`),text('small',`${row.dataset.sizeLabel}: ${item.Size>0?bytes(item.Size):row.dataset.unknown}`));
      const digest=text('code',item.Digest.slice(0,19)+'…');digest.title=item.Digest;latest.append(digest);if(item.Platforms?.length)latest.append(text('small',item.Platforms.join(', ')));
    }catch(error){
      if(!row.isConnected)return;
      const retry=text('button',row.dataset.failed);retry.type='button';retry.className='button button--quiet button--compact';
      retry.addEventListener('click',()=>{retry.disabled=true;queue.push(row);pump();},{once:true});tags.replaceChildren(text('small',error.message),retry);
    }finally{clearTimeout(timer);activeReads.delete(row);}
  }
  function pump(){while(active<2&&queue.length){const row=queue.shift();if(!row.isConnected)continue;active++;read(row).finally(()=>{active--;pump();});}}
  const visible=new IntersectionObserver(entries=>{for(const entry of entries){if(entry.isIntersecting){visible.unobserve(entry.target);queue.push(entry.target);}}pump();},{rootMargin:'200px'});
  function discover(){
    for(const[row,controller]of activeReads)if(!row.isConnected)controller.abort();
    document.querySelectorAll('[data-registry-summary]:not([data-summary-ready])').forEach(row=>{row.dataset.summaryReady='1';visible.observe(row);});
    document.querySelectorAll('[data-registry-selection]:not([data-registry-ready])').forEach(form=>{form.dataset.registryReady='1';selection(form);});
    document.querySelectorAll('[data-registry-auth]:not([data-auth-ready])').forEach(form=>{form.dataset.authReady='1';auth(form);});
    document.querySelectorAll('[data-registry-draft]:not([data-draft-ready])').forEach(form=>{
      form.dataset.draftReady='1';const values=drafts.get(draftKey(form));
      if(values&&!form.closest('main').querySelector('[role="alert"],[role="status"]')) for(const saved of values){const input=form.elements.namedItem(saved.name);if(input){input.value=saved.value;if(input.type==='checkbox')input.checked=saved.checked;}}
      if(form.matches('[data-registry-auth]'))auth(form);
    });
  }
  new MutationObserver(discover).observe(document.body,{childList:true,subtree:true});discover();
})();

(() => {
  const initialized = new WeakSet();

  function initialize(list) {
    if (initialized.has(list)) return;
    initialized.add(list);
    const key = `scriptboard.dashboard.registry.${list.dataset.registryCardTree}.collapsed`;
    let collapsed = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(saved)) collapsed = new Set(saved.filter(value => typeof value === "string"));
    } catch (_) { /* Keep native disclosures usable when browser storage is unavailable. */ }
    const groups = new Map();
    for (const row of Array.from(list.children)) {
      if (!row.matches("[data-registry-image]")) continue;
      const parts = (row.dataset.registryPath || "").split("/");
      parts.pop();
      let parent = list;
      let prefix = "";
      for (const part of parts) {
        prefix += part + "/";
        if (!groups.has(prefix)) {
          const group = document.createElement("details");
          group.className = "custom-dashboard-registry-group";
          group.dataset.registryPrefix = prefix;
          group.open = !collapsed.has(prefix);
          const summary = document.createElement("summary");
          const label = document.createElement("span");
          label.textContent = part + "/";
          const count = document.createElement("small");
          summary.append(label, count);
          group.append(summary);
          parent.append(group);
          const groupPrefix = prefix;
          group.addEventListener("toggle", () => {
            if (!group.isConnected) return;
            if (group.open) collapsed.delete(groupPrefix); else collapsed.add(groupPrefix);
            try { localStorage.setItem(key, JSON.stringify(Array.from(collapsed))); } catch (_) {}
          });
          groups.set(prefix, {group, count, size: 0});
        }
        const entry = groups.get(prefix);
        entry.count.textContent = String(++entry.size);
        parent = entry.group;
      }
      parent.append(row);
    }
  }

  function discover(root) {
    if (!(root instanceof Element || root instanceof Document)) return;
    if (root.matches?.("[data-registry-card-tree]")) initialize(root);
    root.querySelectorAll("[data-registry-card-tree]").forEach(initialize);
  }
  // Reapply grouping after dashboard refresh and soft navigation replace the rendered list.
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) discover(node);
  }).observe(document.body, {childList: true, subtree: true});
  discover(document);
})();

(() => {
  if (window.scriptBoardGitProjects) return;
  window.scriptBoardGitProjects = true;
  const selection = () => [...document.querySelectorAll("[data-git-select]")];
  function renderSelection() {
    const form = document.querySelector("[data-git-batch]");
    if (!form) return;
    const all = document.querySelector("[data-git-all]");
    const inputs = selection();
    const checked = inputs.filter(input => input.checked);
    if (all) {
      all.checked = checked.length > 0 && checked.length === inputs.length;
      all.indeterminate = checked.length > 0 && checked.length < inputs.length;
      all.disabled = !inputs.length;
    }
    form.hidden = checked.length === 0;
    const label = form.querySelector("[data-git-selected]");
    const text = label.dataset.selectedLabel.replace("%d", checked.length);
    if (label.textContent !== text) label.textContent = text;
    const force = form.querySelector("[data-git-force]");
    const url = new URL(force.dataset.gitForceUrl, location.href);
    checked.forEach(input => url.searchParams.append("project_id", input.value));
    force.href = url.pathname + url.search;
    inputs.forEach(input => { input.closest("tr").dataset.selected = input.checked; });
  }

  function renderCheckoutMode() {
    const mode = document.querySelector("[data-git-mode]");
    if (!mode) return;
    const existing = mode.value === "existing";
    mode.form.querySelector("[data-git-branch]").hidden = existing;
    mode.form.querySelector("[data-git-remote]").required = !existing;
  }

  document.addEventListener("change", event => {
    if (event.target.matches("[data-git-all]")) selection().forEach(input => { input.checked = event.target.checked; });
    if (event.target.matches("[data-git-all], [data-git-select]")) renderSelection();
    if (event.target.matches("[data-git-mode]")) renderCheckoutMode();
  });
  document.addEventListener("click", event => {
    if (event.target.closest("[data-git-clear]")) {
      selection().forEach(input => { input.checked = false; });
      renderSelection();
      document.querySelector("[data-git-all]")?.focus();
    }
  });

  let polling = false;
  async function refreshRun() {
    const current = document.querySelector("[data-git-live]:not([data-git-finished])");
    if (!current || polling || document.hidden) return;
    polling = true;
    try {
      const response = await fetch(current.dataset.gitLive, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok || !current.isConnected) return;
      const content = new DOMParser().parseFromString(await response.text(), "text/html").querySelector("[data-git-live]");
      if (!content || !current.isConnected) return;
      const finished = content.hasAttribute("data-git-finished");
      if (current.innerHTML !== content.innerHTML) {
        current.replaceChildren(...content.childNodes);
      }
      if (finished) current.setAttribute("data-git-finished", "");
    } catch {
      // The next poll can recover from a temporary connection failure.
    } finally {
      polling = false;
    }
  }

  const initialize = () => {
    renderSelection();
    renderCheckoutMode();
  };
  initialize();
  new MutationObserver(records => {
    const insertedForm = records.some(record => [...record.addedNodes].some(node =>
      node instanceof Element && (node.matches("[data-git-table], [data-git-mode]") || node.querySelector("[data-git-table], [data-git-mode]"))
    ));
    if (insertedForm) initialize();
  }).observe(document.body, { childList: true, subtree: true });
  setInterval(refreshRun, 1400);
})();

(() => {
  document.addEventListener(
    "click",
    (event) => {
      const link = event.target.closest?.("a[href]");
      if (
        !link ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        link.target ||
        link.hasAttribute("download")
      )
        return;
      const dest = new URL(link.href, location.href);
      // Load the document policy for xterm's generated styles when entering the workspace.
      if (
        dest.origin === location.origin &&
        dest.pathname.startsWith("/remote/") !==
          location.pathname.startsWith("/remote/")
      )
        event.stopImmediatePropagation();
    },
    true,
  );
  let current, dispose;
  async function mount() {
    const next = document.querySelector("[data-remote-workspace]");
    if (current === next) return;
    dispose?.();
    dispose = undefined;
    current = next;
    if (!next) return;
    try {
      const { mountWorkspace } = await import("/assets/remote/workspace.js");
      if (current === next) dispose = mountWorkspace(next);
    } catch (error) {
      next.querySelector(".rw-status").textContent = error.message;
    }
  }
  let fleet, refresh;
  function mountFleet() {
    const region = document.querySelector("[data-remote-fleet]");
    if (region === fleet) return;
    fleet = region;
    clearTimeout(refresh);
    if (!region) return;
    const error = region.parentElement.querySelector("[data-ssh-refresh-error]");
    async function update() {
      try {
        const response = await fetch("/remote/overview", {
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw Error(response.statusText);
        const nodes = await response.json();
        if (fleet !== region) return;
        const template = document.querySelector("template[data-ssh-card]");
        const count = document.querySelector("[data-fleet-count]");
        if (!template || !count) return;
        const zh = document.documentElement.lang.startsWith("zh");
        count.textContent = Number(count.dataset.managedCount) + nodes.length;
        const existing = new Map(
          Array.from(region.querySelectorAll("[data-ssh-node]"), (card) => [
            card.dataset.sshNode,
            card,
          ]),
        );
        for (const node of nodes) {
          const card =
            existing.get(node.ID) ||
            template.content.firstElementChild.cloneNode(true);
          existing.delete(node.ID);
          card.dataset.sshNode = node.ID;
          card.href = "/remote/monitor?host=" + encodeURIComponent(node.ID);
          card.querySelector("[data-name]").textContent = node.Name;
          const metric = node.Metric;
          const pending = !metric.Time;
          const severity = metric.Error
            ? "danger"
            : pending || node.Alert
              ? "warn"
              : "ok";
          const label = metric.Error
            ? zh
              ? "离线"
              : "Offline"
            : pending
              ? zh
                ? "等待采样"
                : "Awaiting sample"
              : node.Alert
                ? zh
                  ? "告警"
                  : "Alert"
                : zh
                  ? "在线"
                  : "Online";
          card.querySelector(".mdot").className = "mdot " + severity;
          const status = card.querySelector("[data-status]");
          status.className = "pill " + severity;
          status.textContent = label;
          for (const row of card.querySelectorAll("[data-metric]")) {
            const value = metric[row.dataset.metric];
            const valid = !pending && !metric.Error && Number.isFinite(value);
            row.querySelector("b").textContent = valid
              ? value.toFixed(1) + "%"
              : "—";
            row
              .querySelector(".track-fill")
              .setAttribute(
                "width",
                valid ? Math.max(0, Math.min(100, value)) : 0,
              );
          }
          card.querySelector("[data-diagnostic]").textContent =
            metric.Error || "";
          const time = card.querySelector("time");
          if (metric.Time) {
            const date = new Date(metric.Time * 1000);
            time.dateTime = date.toISOString();
            time.textContent = date.toLocaleString(
              document.documentElement.lang,
              {
                year: "numeric",
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              },
            );
          } else {
            time.removeAttribute("datetime");
            time.textContent = "";
          }
          if (!card.isConnected) region.append(card);
        }
        for (const card of existing.values()) card.remove();
        error.hidden = true;
      } catch {
        if (fleet === region) error.hidden = false;
      } finally {
        if (fleet === region)
          refresh = setTimeout(update, 15000);
      }
    }
    update();
  }
  new MutationObserver(mountFleet).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  mountFleet();
  new MutationObserver(mount).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  mount();
})();

(() => {
  let timer,
    polling = false;
  async function sync() {
    clearTimeout(timer);
    const nav = document.querySelector("[data-remote-update-nav]");
    const panel = document.querySelector("[data-remote-update-progress]");
    let busy = false;
    if (polling || document.hidden || (!nav && !panel)) return;
    polling = true;
    try {
      const response = await fetch("/settings/updates/status", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = await response.json(),
        prep = data.preparation || {};
      busy = ["queued", "downloading", "verifying"].includes(prep.phase);
      const ready = data.operation?.phase === "prepared",
        zh = !document.documentElement.lang.startsWith("en");
      const text = ready
        ? zh
          ? "更新已就绪"
          : "Update ready"
        : busy
          ? zh
            ? "准备更新"
            : "Preparing update"
          : zh
            ? "有可用更新"
            : "Update available";
      const percent =
        prep.total > 0
          ? Math.min(100, Math.floor((prep.received * 100) / prep.total))
          : null;
      if (nav) {
        nav.hidden =
          !data.can_check ||
          (!ready && !busy && data.check_status !== "available");
        nav.lastElementChild.textContent =
          text + (busy && percent !== null ? " " + percent + "%" : "");
      }
      if (panel) {
        if (!busy) {
          location.reload();
          return;
        }
        const progress = panel.querySelector("progress");
        if (percent !== null) {
          progress.max = 100;
          progress.value = percent;
        } else {
          progress.removeAttribute("value");
        }
      }
    } catch {
    } finally {
      polling = false;
      timer = setTimeout(sync, busy || panel ? 1500 : 90000);
    }
  }
  document.addEventListener("visibilitychange", sync);
  document.addEventListener(
    "submit",
    (e) => {
      if (e.target.action?.endsWith("/settings/updates/prepare"))
        setTimeout(sync, 500);
    },
    true,
  );
  sync();
})();
