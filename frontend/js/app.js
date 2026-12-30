async function load() {
  const status = document.getElementById("status");
  try {
    const res = await fetch("/api/hello");
    const data = await res.json();
    document.getElementById("version").textContent = data.version;
    document.getElementById("visits").textContent = data.visits;
    status.textContent = "Backend and database are working.";
    status.className = "status ok";
  } catch (e) {
    status.textContent = "Backend not reachable.";
    status.className = "status fail";
  }
}

load();
