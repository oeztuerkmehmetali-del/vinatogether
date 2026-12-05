(function () {
  try {
    var bad = typeof WebAssembly !== 'object' || typeof Worker !== 'function';
    if (!bad) {
      // module workers: a browser that supports them reads options.type; one that does not never touches it
      var read = false, url = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }));
      try {
        var w = new Worker(url, { get type() { read = true; return 'classic'; } });
        w.terminate();
      } finally { URL.revokeObjectURL(url); }
      bad = !read;
    }
    if (bad) document.getElementById('oldbrowser').hidden = false;
  } catch (e) { /* the probe itself failed for an unrelated reason: say nothing */ }
})();
