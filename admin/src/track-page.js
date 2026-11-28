// Local development entry; the packaging script replaces this file with the
// actual shared module so both local and deployed code use the same renderer.
import shared from "../../scripts/track-page.js";

export const { escapeHtml, paragraphsHtml, trackPage } = shared;
