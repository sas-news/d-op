// Progressive mobile navigation. The page works without JS: the nav stays
// visible in document order. Once this script runs, <=48rem viewports get a
// compact menu button and a two-column dropdown.
;(() => {
  document.documentElement.dataset.menuReady = "true"

  const init = () => {
    const header = document.querySelector(".site-header")
    const toggle = header?.querySelector(".nav-toggle")
    const nav = header?.querySelector(".site-nav")
    if (
      !(header instanceof HTMLElement) ||
      !(toggle instanceof HTMLButtonElement) ||
      !(nav instanceof HTMLElement)
    ) {
      return
    }

    const setOpen = (open) => {
      toggle.setAttribute("aria-expanded", String(open))
      toggle.setAttribute("aria-label", open ? "メニューを閉じる" : "メニュー")
      toggle.classList.toggle("is-open", open)
      nav.classList.toggle("is-open", open)
    }

    toggle.addEventListener("click", () => {
      setOpen(toggle.getAttribute("aria-expanded") !== "true")
    })

    nav.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("a") !== null) setOpen(false)
    })

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || toggle.getAttribute("aria-expanded") !== "true") return
      setOpen(false)
      toggle.focus()
    })

    document.addEventListener("click", (event) => {
      if (toggle.getAttribute("aria-expanded") !== "true") return
      if (event.target instanceof Node && header.contains(event.target)) return
      setOpen(false)
    })

    const desktop = window.matchMedia("(min-width: 48.0625rem)")
    desktop.addEventListener("change", (event) => {
      if (event.matches) setOpen(false)
    })
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true })
  } else {
    init()
  }
})()
