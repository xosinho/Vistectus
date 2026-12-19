/* =====================================================================
   D&D CAMPAIGNS — page title
   ---------------------------------------------------------------------
   <body data-title="The Party" data-campaign-name="The Wheel of Time">
   -> "The Party · The Wheel of Time · VisTectus"
   ===================================================================== */
(function () {
  "use strict";
  function setTitle() {
    var b = document.body, page = b.getAttribute("data-title"), camp = b.getAttribute("data-campaign-name");
    if (!camp) return;
    document.title = (page && page !== "Campaign" ? page + " · " : "") + camp + " · VisTectus";
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setTitle);
  else setTitle();
})();

/* On a narrow screen the tab bar scrolls sideways. Bring the current
   page's tab into view so the reader can see where they are. */
(function () {
  "use strict";
  function showCurrentTab() {
    var a = document.querySelector('.tabs a[aria-current="page"]');
    if (!a) return;
    var bar = a.parentNode;
    if (bar.scrollWidth <= bar.clientWidth) return;
    bar.scrollLeft = Math.max(0, a.offsetLeft - (bar.clientWidth - a.offsetWidth) / 2);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showCurrentTab);
  else showCurrentTab();
})();
