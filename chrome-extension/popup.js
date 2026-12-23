if (!navigator.platform.includes('Mac')) document.getElementById('paste-key').textContent = 'Ctrl V'
for (const mode of ['section', 'page']) {
  document.getElementById(mode).addEventListener('click', async () => {
    const status = document.getElementById('status')
    const buttons = document.querySelectorAll('button')
    buttons.forEach((button) => {
      button.disabled = true
    })
    status.dataset.error = 'false'
    status.textContent = 'Opening capture…'
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (!tab?.id || !/^https?:/.test(tab.url || ''))
        throw new Error('Open a regular website first. Chrome internal pages cannot be captured.')
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['capture.js'] })
      const [page] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async (mode) => {
          if (window.__doopCaptureCleanup) {
            window.__doopCaptureCleanup()
            await new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)))
          }
          return mode === 'page' && document.documentElement.scrollHeight > window.innerHeight
        },
        args: [mode],
      })
      let frozenView = null
      if (page.result) {
        frozenView = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
        const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId })
        if (active?.id !== tab.id) throw new Error('The active tab changed. Open capture again.')
      }
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, documentIds: [page.documentId] },
        func: (mode, frozenView) => window.__doopCapture(mode, frozenView),
        args: [mode, frozenView],
      })
      window.close()
    } catch (error) {
      status.dataset.error = 'true'
      status.textContent = error.message
      buttons.forEach((button) => {
        button.disabled = false
      })
    }
  })
}
