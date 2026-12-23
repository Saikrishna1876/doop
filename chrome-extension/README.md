# Doop Capture

Load this directory in Chrome at `chrome://extensions` → Developer mode → Load unpacked. No build or API key required.

1. Open the website you want to capture and click Doop Capture.
2. Choose **Capture entire page** or **Select a section**, then click an element on the page. Escape cancels selection.
3. Click **Copy to Doop** in the page banner.
4. Open an editable Doop canvas and paste. The capture becomes an editable HTML frame, centered in the viewport, with undo support.

Captures run locally and use only temporary access to the active tab. The extension does not send data to a server. Pasting into Doop saves the HTML using your existing signed-in session. Review sensitive page content before sharing a canvas. Form values are excluded.

The extension snapshots the currently loaded DOM, stores styling differences on the editable layers and lets descendants inherit typography and color from their parents. It captures generated content, open shadow roots, available web fonts and stills of readable video and canvas elements. Images, backgrounds, fonts and some videos can reference their source websites. During a full-page scan, the progress bar appears over a still of your starting view while the page scrolls underneath to load offscreen content. Finishing the scan or pressing Escape restores your scroll position. The still stays in the tab and is discarded after the scan. Embedded frames, closed shadow roots and virtualized offscreen content can be missing. Animations, protected media and layout that depends on the surrounding page can look different.

Each paste creates an independent frame. If the inline capture exceeds the frame budget, repeated styles are stored once. If it still exceeds the budget, the stylesheet is saved as a separate canvas asset during paste. The saved frame HTML must fit within 3 MB and the separate stylesheet within 5 MB. If either is larger, select a smaller section. Chrome internal pages and the Chrome Web Store restrict extension injection.
