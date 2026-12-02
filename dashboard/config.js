// Where the dashboard finds the API.
// Leave apiUrl empty to use this page's host on port 5000 (works when the
// dashboard and API run on the same server VM).
window.MONITOR_CONFIG = {
  apiUrl: "",              // example: "http://10.0.0.5:5000"
  refreshSeconds: 15,      // how often the VM list and alerts refresh
  staleAfterSeconds: 60    // a VM with no reading for this long is shown as stale
};
