chrome.action.onClicked.addListener((tab) => {
  const u = tab.url && /^https?:/i.test(tab.url) ? '?u=' + encodeURIComponent(tab.url) : '';
  void chrome.tabs.create({ url: chrome.runtime.getURL('app.html') + u });
});
