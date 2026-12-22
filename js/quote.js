/* ============================================================
   PSI Quote Request Questionnaire — engine
   Guided, branching, multiple-choice flow per the provided spec:
   - Q0 project-type gateway routes into one of 10 flows
   - "Other / Need guidance" always available as a fallback
   - Visual progress bar ("Question X of Y")
   - Skip logic (e.g., no shower-niche question for tub-only)
   - Universal intake block at the end of every flow
   - Compiles all answers into a single intake email
   ============================================================ */
(() => {
  "use strict";
  // Where the request is posted. A form relay is used because the site is
  // static — GitHub Pages cannot run server code of its own. Swapping the
  // provider is a one-line change here.
  const SEND = {
    endpoint: window.PSI_FORM_ENDPOINT || "https://api.web3forms.com/submit",
    accessKey: window.PSI_FORM_KEY || "",
    to: "info@psiconstructionpa.com",
  };

  // Photos and videos go to PSI's own cloud storage (Supabase, bucket
  // "quote-uploads"). Visitors can only ADD files there — never list, read
  // others' files, or delete. Each submission gets its own random folder, and
  // the lead email carries a link to every file.
  const MEDIA = {
    url: window.PSI_MEDIA_URL || "https://lyjqdbgwleahdxhvuhgk.supabase.co",
    key: window.PSI_MEDIA_KEY || "sb_publishable_emHmzeMvkUlEGZx8l02ZdA_olvWkmlv",
    bucket: "quote-uploads",
    maxBytes: 50 * 1024 * 1024, // storage plan's per-file ceiling
  };

  // PSI Command (the office app) checks addresses and emails for this form
  // and keeps every lead on the Contacts list.
  const APP = window.PSI_APP_URL || "https://app.psiconstructionpa.com";

  const DATA = window.PSI_QUOTE;
  const root = document.getElementById("quoteApp");
  if (!root || !DATA) return;

  const state = {
    stage: "gateway", // gateway | flow | intake | done
    flowKey: null,
    gatewayChoice: null,
    qIndex: 0,
    answers: [], // [{q, a}]
    keyed: {}, // answers by question id (for skip logic)
    intake: {},
    files: [], // File objects picked in the photos field
  };

  function activeQuestions() {
    const flow = DATA.flows[state.flowKey];
    if (!flow) return [];
    return flow.questions.filter((q) => !(q.skipIf && q.skipIf(state.keyed)));
  }

  function totalSteps() {
    // questions in the active flow + 1 intake step
    return (state.flowKey ? activeQuestions().length : 0) + 1;
  }

  // ---------------- Drop-off instrumentation ----------------
  // Records how far each visitor gets through the questionnaire so the
  // abandonment point is visible in GA4. Fires once per step per visit:
  // going Back and forward again does not double-count, so the event counts
  // read as a clean funnel (how many reached Q1, Q2, Q3 ...).
  // Measurement only. It changes nothing a visitor sees or has to answer.
  let furthestStep = -1;

  // The first question renders before the Google tag has finished loading, so
  // events are queued and flushed as soon as gtag exists. Without this the
  // opening step is silently lost and the funnel has no denominator.
  const pendingEvents = [];
  let flushTimer = null;
  let flushTries = 0;

  function flushEvents() {
    if (typeof window.gtag !== "function") return;
    while (pendingEvents.length) {
      const e = pendingEvents.shift();
      try {
        window.gtag("event", e[0], e[1]);
      } catch (err) {}
    }
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
  }

  function track(name, params) {
    pendingEvents.push([name, params || {}]);
    flushEvents();
    if (pendingEvents.length && !flushTimer) {
      flushTries = 0;
      flushTimer = setInterval(() => {
        flushTries++;
        flushEvents();
        if (flushTries > 20 && flushTimer) {
          // Tag never arrived (blocker, offline). Stop trying and drop them.
          clearInterval(flushTimer);
          flushTimer = null;
          pendingEvents.length = 0;
        }
      }, 500);
    }
  }

  function trackStep(stepNum, name, extra) {
    if (stepNum <= furthestStep) return;
    furthestStep = stepNum;
    const p = {
      step_number: stepNum,
      total_steps: totalSteps(),
      flow: state.flowKey || state.gatewayChoice || "none",
    };
    if (extra) Object.keys(extra).forEach((k) => (p[k] = extra[k]));
    track(name, p);
  }

  function render() {
    root.innerHTML = "";
    if (state.stage === "gateway") return renderGateway();
    if (state.stage === "flow") return renderQuestion();
    if (state.stage === "intake") return renderIntake();
    if (state.stage === "done") return renderDone();
  }

  function progressBlock(stepNum, total, label) {
    const wrap = el("div", "quote__progress");
    const lab = el("div", "quote__progress-label");
    lab.textContent = label || `Question ${stepNum} of ${total}`;
    const bar = el("div", "quote__progress-bar");
    const fill = el("div", "quote__progress-fill");
    fill.style.width = Math.round((stepNum / total) * 100) + "%";
    bar.appendChild(fill);
    wrap.append(lab, bar);
    return wrap;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function optionButtons(options, onPick) {
    const list = el("div", "quote__opts");
    options.forEach((label) => {
      const b = el("button", "quote__opt", label);
      b.type = "button";
      b.addEventListener("click", () => onPick(label));
      list.appendChild(b);
    });
    return list;
  }

  function backButton(handler) {
    const b = el("button", "quote__back", "← Back");
    b.type = "button";
    b.addEventListener("click", handler);
    return b;
  }

  // ---------------- Gateway (Q0) ----------------
  function renderGateway() {
    trackStep(0, "quote_open");
    root.appendChild(progressBlock(0, 1, "Let's scope your project"));
    root.appendChild(el("h3", "quote__q", DATA.gateway.q));
    root.appendChild(
      optionButtons(
        DATA.gateway.options.map((o) => o.label),
        (label) => {
          const opt = DATA.gateway.options.find((o) => o.label === label);
          state.gatewayChoice = label;
          state.answers = [{ q: DATA.gateway.q, a: label }];
          state.keyed = {};
          state.qIndex = 0;
          if (opt && opt.flow) {
            state.flowKey = opt.flow;
            state.stage = "flow";
          } else {
            // "Multiple of the above" / "Not sure yet" — straight to intake
            state.flowKey = null;
            state.stage = "intake";
          }
          render();
        },
      ),
    );
  }

  // ---------------- Flow questions ----------------
  function renderQuestion() {
    const qs = activeQuestions();
    if (state.qIndex >= qs.length) {
      state.stage = "intake";
      return render();
    }
    const q = qs[state.qIndex];
    const total = totalSteps();

    trackStep(state.qIndex + 1, "quote_step", { question: String(q.q).slice(0, 90) });
    root.appendChild(progressBlock(state.qIndex + 1, total));
    root.appendChild(el("h3", "quote__q", q.q));
    if (q.note) root.appendChild(el("p", "quote__note", "(" + q.note + ")"));

    const opts = q.opts.concat(
      q.opts.includes(DATA.fallbackOption) ? [] : [DATA.fallbackOption],
    );
    root.appendChild(
      optionButtons(opts, (label) => {
        state.answers.push({ q: q.q, a: label });
        if (q.id) state.keyed[q.id] = label;
        state.qIndex++;
        render();
      }),
    );

    const controls = el("div", "quote__controls");
    controls.appendChild(
      backButton(() => {
        if (state.qIndex === 0) {
          state.stage = "gateway";
          state.answers = [];
          state.keyed = {};
        } else {
          state.qIndex--;
          const removed = state.answers.pop();
          const prevQ = qs[state.qIndex];
          if (prevQ && prevQ.id) delete state.keyed[prevQ.id];
          void removed;
        }
        render();
      }),
    );
    root.appendChild(controls);
  }

  // ---------------- Universal intake block ----------------
  function renderIntake() {
    const total = totalSteps();
    root.appendChild(
      progressBlock(
        total,
        total,
        state.flowKey
          ? `Last step — Question ${total} of ${total}`
          : "Last step — how do we reach you?",
      ),
    );
    trackStep(total, "quote_intake");
    root.appendChild(el("h3", "quote__q", "Almost done — contact details"));

    const form = el("form", "quote__form");
    DATA.intake.forEach((f) => {
      const field = el("div", "quote__field");
      const label = el("label", null, f.label + (f.required ? " *" : ""));
      label.setAttribute("for", "qf_" + f.key);
      field.appendChild(label);
      let input;
      if (f.type === "select") {
        input = document.createElement("select");
        f.opts.forEach((o) => {
          const op = document.createElement("option");
          op.value = op.textContent = o;
          input.appendChild(op);
        });
      } else if (f.type === "textarea") {
        input = document.createElement("textarea");
      } else {
        input = document.createElement("input");
        input.type = f.type;
        if (f.type === "file") {
          input.multiple = true;
          input.accept = "image/*,video/*";
        }
      }
      input.id = "qf_" + f.key;
      if (f.required) input.required = true;
      if (f.autocomplete) input.setAttribute("autocomplete", f.autocomplete);
      if (f.type === "address") {
        label.setAttribute("for", "qf_address_search");
        field.appendChild(addressField());
        form.appendChild(field);
        return;
      }
      if (f.type === "consent") {
        field.innerHTML = "";
        field.appendChild(consentField());
        form.appendChild(field);
        return;
      }
      field.appendChild(input);
      if (f.type === "email") wireEmail(input, field);
      if (f.type === "tel") wirePhone(input, field);
      form.appendChild(field);
    });

    const controls = el("div", "quote__controls");
    controls.appendChild(
      backButton(() => {
        if (state.flowKey) {
          state.stage = "flow";
          state.qIndex = Math.max(0, activeQuestions().length - 1);
          state.answers.pop();
        } else {
          state.stage = "gateway";
          state.answers = [];
        }
        render();
      }),
    );
    const submit = el("button", "btn", "Send Request");
    submit.type = "submit";
    controls.appendChild(submit);
    form.appendChild(controls);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (form.dataset.checking) return;
      form.dataset.checking = "1";
      submit.disabled = true;
      const was = submit.textContent;
      submit.textContent = "Checking…";
      const problem = await validateContact();
      delete form.dataset.checking;
      submit.disabled = false;
      submit.textContent = was;
      if (problem) {
        problem.focus();
        problem.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      DATA.intake.forEach((f) => {
        if (f.type === "address") {
          state.intake.address = addr.label();
          state.intake.zip = addr.zip();
          return;
        }
        if (f.type === "consent") {
          const box = document.getElementById("qf_updates");
          state.intake.updates = box && box.checked ? "Yes — OK to send updates" : "";
          return;
        }
        const input = document.getElementById("qf_" + f.key);
        if (!input) return;
        if (f.type === "file") {
          state.files = Array.from(input.files || []);
          state.intake[f.key] = state.files.length
            ? state.files.length + " file(s) attached"
            : "";
        } else {
          state.intake[f.key] = input.value.trim();
        }
      });
      state.stage = "done";
      render();
    });

    root.appendChild(form);
  }

  // ---------------- Summary + send ----------------
  function buildSummary() {
    const flow = state.flowKey ? DATA.flows[state.flowKey] : null;
    const lines = [];
    lines.push("PSI CONSTRUCTION — QUOTE REQUEST");
    lines.push("Project type: " + (flow ? flow.title : state.gatewayChoice));
    lines.push("");
    lines.push("— Project details —");
    state.answers.forEach((a) => lines.push(a.q + "\n  → " + a.a));
    lines.push("");
    lines.push("— Contact —");
    const labels = {
      name: "Full name",
      email: "Email",
      phone: "Phone",
      contactMethod: "Preferred contact",
      address: "Project address",
      bestTime: "Best time to reach",
      heard: "How they heard about PSI",
      updates: "Updates by email/text",
      notes: "Notes",
    };
    Object.keys(labels).forEach((k) => {
      if (state.intake[k]) lines.push(labels[k] + ": " + state.intake[k]);
    });
    return lines.join("\n");
  }

  function renderDone() {
    const summary = buildSummary();
    const flow = state.flowKey ? DATA.flows[state.flowKey] : null;
    // Sending is the moment the visitor has worked towards, so the review
    // screen is replaced outright rather than annotated with a status line.
    function showConfirmation() {
      const method = (state.intake.contactMethod || "").toLowerCase();
      const how =
        method === "call" ? "a phone call"
        : method === "text" ? "a text"
        : method === "either" ? "a call or a text"
        : "email";
      const when = state.intake.bestTime
        ? " We have you down as best reached in the " +
          state.intake.bestTime.toLowerCase() + "."
        : "";

      root.innerHTML = "";
      const wrap = el("div", "quote__sent");

      wrap.innerHTML =
        '<div class="sent__burst" aria-hidden="true">' +
          Array.from({ length: 14 })
            .map(function (_, i) { return '<i style="--i:' + i + '"></i>"'; })
            .join("")
            .replace(/"/g, "") +
        '</div>' +
        '<svg class="sent__tick" viewBox="0 0 52 52" aria-hidden="true">' +
          '<circle class="sent__tick-ring" cx="26" cy="26" r="24"/>' +
          '<path class="sent__tick-mark" d="M14 27l8 8 16-16"/>' +
        '</svg>' +
        '<h3 class="sent__title">Message delivered to PSI</h3>' +
        '<p class="sent__lead">Expect an answer within 24 hours, by ' + how + "." + when + '</p>' +
        (state.intake.email
          ? '<p class="sent__thanks">We also emailed a confirmation to <strong>' + escapeHtml(state.intake.email) +
            '</strong>. If you don\'t see it in a few minutes, check your spam folder.</p>'
          : "") +
        '<p class="sent__thanks">Thanks for the detail you put in — it means we can come back to you ' +
          'with real numbers rather than a guess. We appreciate the opportunity to quote your project.</p>' +
        (state.mediaMissed && state.mediaMissed.length
          ? '<p class="sent__note">' + state.mediaMissed.length + ' file(s) were too large or did not upload (' +
            state.mediaMissed.map(escapeHtml).join(", ") +
            '). Please email them to <a href="mailto:sam@psiconstructionpa.com">sam@psiconstructionpa.com</a>.</p>'
          : "") +
        '<p class="sent__note">Something urgent in the meantime? Call us on ' +
          '<a href="tel:5703388774">570-338-8<span class="tel-psi">PSI</span>&nbsp;(774)</a>.</p>';

      root.appendChild(wrap);
      wrap.scrollIntoView({ block: "center", behavior: "smooth" });
    }

    const subject =
      "Quote Request — " +
      (flow ? flow.title : state.gatewayChoice) +
      (state.intake.name ? " — " + state.intake.name : "");

    // No review step: the request goes out as soon as the visitor presses Send Request.
    const done = el("div", "quote__done");
    done.appendChild(el("h3", null, "Sending your request…"));
    const p = el("p", "body-copy");
    p.style.margin = "0 auto 18px";
    p.textContent = state.files.length
      ? "Uploading your " + state.files.length + " photo/video file(s) — keep this page open for a moment."
      : "One moment.";
    done.appendChild(p);
    root.appendChild(done);

    const controls = el("div", "quote__controls");
    controls.style.display = "none"; // only shown if sending fails
    controls.appendChild(
      backButton(() => {
        state.stage = "intake";
        render();
      }),
    );

    const btns = el("div");
    btns.style.display = "flex";
    btns.style.gap = "10px";
    const send = el("button", "btn", "Try again");
    send.type = "button";

    const status = el("p", "quote__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.style.margin = "10px 0 0";

    // Last resort only: if the relay cannot be reached, the visitor still has a
    // way to get the request to us rather than losing everything they typed.
    function mailtoFallback() {
      const href =
        "mailto:" + SEND.to +
        "?subject=" + encodeURIComponent(subject) +
        "&body=" + encodeURIComponent(summary);
      status.innerHTML =
        "We could not reach the server. " +
        '<a href="' + href + '">Open this in your email app</a> ' +
        "or call us on 570-338-8774.";
      done.querySelector("h3").textContent = "We couldn't send that";
      p.textContent = "Nothing you typed is lost. Press Try again, or use one of the options below.";
      controls.style.display = "";
    }

    send.addEventListener("click", async () => {
      if (send.disabled) return;
      send.disabled = true;
      let media = { links: [], missed: [] };
      if (state.files.length) {
        try {
          media = await uploadMedia(state.files, (i, n) => {
            send.textContent = "Uploading " + i + " of " + n + "…";
          });
        } catch (e) {
          media = { links: [], missed: state.files.map((f) => f.name) };
        }
      }
      state.mediaMissed = media.missed;
      send.disabled = false;
      await sendRequest(media);
    });

    async function sendRequest(media) {
      if (send.disabled) return;
      send.disabled = true;
      send.textContent = "Sending…";
      status.textContent = "";

      let message = summary;
      if (media.links.length) {
        message += "\n\n— Photos & videos (" + media.links.length + ") —\n" +
          media.links.map((l, i) => (i + 1) + ". " + l).join("\n");
      }
      if (media.missed.length) {
        message += "\n\nCould NOT upload (too large or failed) — ask the client to email: " +
          media.missed.join(", ");
      }

      const payload = {
        access_key: SEND.accessKey,
        subject: subject,
        from_name: state.intake.name || "Website quote request",
        // Sent by our own verified sender; replyto points at the visitor so
        // hitting Reply in the inbox goes straight back to them. Sending *as*
        // their address would fail SPF/DKIM and land in spam.
        replyto: state.intake.email || "",
        name: state.intake.name || "",
        email: state.intake.email || "",
        phone: state.intake.phone || "",
        address: state.intake.address || "",
        contact_method: state.intake.contactMethod || "",
        best_time: state.intake.bestTime || "",
        heard: state.intake.heard || "",
        project: flow ? flow.title : state.gatewayChoice,
        message: message,
        botcheck: "",            // honeypot — real visitors never fill this
      };

      // Attribution — this is what separates a paid ad click from an organic
      // search. psi-tracking.js stored ?gclid= in a cookie on the landing page.
      const attribution = (window.PSI_attribution && window.PSI_attribution()) || {};
      payload.gclid = attribution.gclid || "";
      payload.traffic_source = attribution.traffic_source || "";
      payload.landing_page = attribution.landing_page || "";

      try {
        const res = await fetch(SEND.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);

        // Delivery succeeded. Now record it for the ads account: fire the
        // Google Ads conversion and write a Lead_Log row carrying the GCLID.
        // Both are best-effort and cannot affect the delivery above.
        try { if (window.PSI_fireConversion) window.PSI_fireConversion(); } catch (e) {}
        saveLead(flow ? flow.title : state.gatewayChoice);
        try { if (window.PSI_submitLead) window.PSI_submitLead(message, subject); } catch (e) {}
        track("quote_submit", { flow: state.flowKey || "none", steps_completed: furthestStep });

        showConfirmation();
      } catch (err) {
        send.disabled = false;
        send.textContent = "Try again";
        mailtoFallback();
      }
    }

    btns.append(send);
    controls.appendChild(btns);
    root.appendChild(controls);
    root.appendChild(status);
    send.click(); // send straight away
  }

  // ---------------- Contact checks: address, email, phone ----------------
  // The address must be a real, specific street address: picked from the
  // lookup (official US Census records + OpenStreetMap), or — for a new lot or
  // a house the lookup doesn't know — typed in full with a 5-digit ZIP.
  const addr = {
    picked: null,      // {label, street, city, state, zip}
    manual: false,
    label() {
      if (this.picked && !this.manual) return this.picked.label;
      const v = (id) => (document.getElementById(id) || {}).value || "";
      const street = v("qf_addr_street").trim();
      const lot = (document.getElementById("qf_addr_lot") || {}).checked;
      return (street || (lot ? "Lot — no house number yet" : "")) + ", " + v("qf_addr_city").trim() +
        ", PA " + v("qf_addr_zip").trim() + (lot && street ? " (new lot, no number yet)" : "");
    },
    zip() {
      if (this.picked && !this.manual) return this.picked.zip;
      return ((document.getElementById("qf_addr_zip") || {}).value || "").trim();
    },
  };

  function hint(field, text, kind) {
    let h = field.querySelector(".quote__hint");
    if (!text) { if (h) h.remove(); return; }
    if (!h) { h = el("p", "quote__hint"); field.appendChild(h); }
    h.className = "quote__hint" + (kind ? " is-" + kind : "");
    h.textContent = "";
    if (typeof text === "string") h.textContent = text; else h.appendChild(text);
  }

  function addressField() {
    addr.picked = null; addr.manual = false;
    const wrap = el("div", "addr");
    const search = document.createElement("input");
    search.type = "text";
    search.id = "qf_address_search";
    search.placeholder = "Start typing — e.g. 36 Hill St, Nanticoke";
    search.setAttribute("autocomplete", "off");
    search.setAttribute("autocapitalize", "words");
    search.setAttribute("role", "combobox");
    search.setAttribute("aria-autocomplete", "list");
    search.setAttribute("aria-expanded", "false");
    search.setAttribute("aria-controls", "qf_address_list");
    const list = el("ul", "addr__list");
    list.id = "qf_address_list";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    const chosen = el("div", "addr__chosen");
    chosen.hidden = true;
    const manualLink = el("button", "addr__manual-link", "Can't find your address? Enter it yourself");
    manualLink.type = "button";
    const manual = el("div", "addr__manual");
    manual.hidden = true;
    manual.innerHTML =
      '<input type="text" id="qf_addr_street" placeholder="Street address (e.g. 36 Hill St)" autocomplete="address-line1">' +
      '<label class="addr__lot"><input type="checkbox" id="qf_addr_lot"> New lot — no house number yet</label>' +
      '<div class="addr__row"><input type="text" id="qf_addr_city" placeholder="City / town" autocomplete="address-level2">' +
      '<input type="text" id="qf_addr_zip" placeholder="ZIP" inputmode="numeric" maxlength="5" autocomplete="postal-code"></div>' +
      '<button type="button" class="addr__manual-link">← Search for it instead</button>';
    wrap.append(search, list, chosen, manualLink, manual);

    let timer = 0, seq = 0, items = [], active = -1;
    function close() { list.hidden = true; search.setAttribute("aria-expanded", "false"); active = -1; }
    function show(results, note) {
      list.innerHTML = "";
      items = results;
      results.forEach((r, i) => {
        const li = el("li", "addr__opt", r.label);
        li.id = "qf_addr_opt_" + i;
        li.setAttribute("role", "option");
        li.addEventListener("mousedown", (e) => { e.preventDefault(); pick(r); });
        list.appendChild(li);
      });
      if (note) list.appendChild(el("li", "addr__note", note));
      list.hidden = !results.length && !note;
      search.setAttribute("aria-expanded", String(!list.hidden));
    }
    function pick(r) {
      addr.picked = r;
      close();
      search.hidden = true;
      manualLink.hidden = true;
      chosen.hidden = false;
      chosen.innerHTML = "";
      const t = el("span", "addr__chosen-text", "✓ " + r.label);
      const change = el("button", "addr__manual-link", "Change");
      change.type = "button";
      change.addEventListener("click", () => {
        addr.picked = null;
        chosen.hidden = true;
        search.hidden = false;
        manualLink.hidden = false;
        search.focus();
      });
      chosen.append(t, change);
      hint(wrap.parentNode, "");
    }
    search.addEventListener("input", () => {
      addr.picked = null;
      clearTimeout(timer);
      const q = search.value.trim();
      if (q.length < 4) { close(); return; }
      timer = setTimeout(async () => {
        const my = ++seq;
        show([], "Looking up…");
        try {
          const res = await fetch(APP + "/api/public/address?q=" + encodeURIComponent(q));
          const data = await res.json();
          if (my !== seq) return;
          const results = data.results || [];
          show(results, results.length ? null
            : /^\d/.test(q) ? "No match yet — keep typing the street and town, or enter it yourself below."
            : "Start with the house number (e.g. 36 Hill St).");
        } catch (e) {
          if (my !== seq) return;
          close();
          setManual(true); // lookup unavailable: never block a customer over it
        }
      }, 280);
    });
    search.addEventListener("keydown", (e) => {
      const opts = list.querySelectorAll(".addr__opt");
      if (list.hidden || !opts.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length;
        opts.forEach((o, i) => o.classList.toggle("is-active", i === active));
        search.setAttribute("aria-activedescendant", opts[active].id);
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        pick(items[active]);
      } else if (e.key === "Escape") close();
    });
    search.addEventListener("blur", () => setTimeout(close, 150));
    function setManual(on) {
      addr.manual = on;
      manual.hidden = !on;
      search.hidden = on;
      manualLink.hidden = on;
      chosen.hidden = true;
      addr.picked = null;
      close();
      if (on) {
        const st = document.getElementById("qf_addr_street");
        if (st && !st.value && /^\d/.test(search.value)) st.value = search.value.split(",")[0].trim();
      }
    }
    manualLink.addEventListener("click", () => { setManual(true); document.getElementById("qf_addr_street").focus(); });
    manual.querySelector(".addr__manual-link").addEventListener("click", () => { setManual(false); search.focus(); });
    return wrap;
  }

  function consentField() {
    const l = el("label", "quote__consent");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = "qf_updates";
    l.append(box, document.createTextNode(
      " Keep me posted — PSI may email or text me occasional updates and offers. Unsubscribe anytime; reply STOP to texts."));
    return l;
  }

  // Common slips in the part after the @.
  const DOMAIN_FIX = {
    "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmai.com": "gmail.com", "gmail.co": "gmail.com",
    "gmail.con": "gmail.com", "gmal.com": "gmail.com", "gmaill.com": "gmail.com", "gnail.com": "gmail.com",
    "gmail.cm": "gmail.com", "gmail.om": "gmail.com", "gmailcom": "gmail.com", "gmail.comm": "gmail.com",
    "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yahoo.co": "yahoo.com", "yahoo.con": "yahoo.com", "yhoo.com": "yahoo.com",
    "hotmal.com": "hotmail.com", "hotmial.com": "hotmail.com", "hotmail.co": "hotmail.com", "hotmail.con": "hotmail.com",
    "outlok.com": "outlook.com", "outlook.co": "outlook.com", "outlook.con": "outlook.com",
    "aol.co": "aol.com", "aol.con": "aol.com", "icloud.co": "icloud.com", "icloud.con": "icloud.com", "iclod.com": "icloud.com",
    "comcast.com": "comcast.net", "verizon.com": "verizon.net", "ptd.com": "ptd.net", "epix.com": "epix.net",
  };
  const emailState = {}; // value → {ok, reason}
  const COMMON = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "aol.com", "icloud.com", "live.com",
    "msn.com", "comcast.net", "verizon.net", "ptd.net", "epix.net", "att.net", "protonmail.com"];
  const REAL = ["ymail.com", "me.com", "mac.com", "mail.com", "gmx.com", "zoho.com", "yahoo.co.uk", "live.ca"];
  function dist(a, b) {
    const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? d[i - 2][j - 2] + 1 : Infinity);
    return d[m][n];
  }
  // One or two letters off a big provider ("gmial.co", "yahooo.com") → suggest it.
  function nearDomain(domain) {
    if (COMMON.includes(domain) || REAL.includes(domain)) return null;
    let best = null, bestD = 3;
    COMMON.forEach((c) => { const dd = dist(domain, c); if (dd < bestD) { bestD = dd; best = c; } });
    return bestD <= 2 ? best : null;
  }

  async function checkEmail(value) {
    const v = value.trim().toLowerCase();
    if (emailState[v]) return emailState[v];
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) return (emailState[v] = { ok: false, reason: "format" });
    const domain = v.split("@")[1];
    const near = DOMAIN_FIX[domain] || nearDomain(domain);
    if (near) return (emailState[v] = { ok: false, reason: "typo", soft: true, fix: v.split("@")[0] + "@" + near });
    try {
      const res = await fetch(APP + "/api/public/email-check?e=" + encodeURIComponent(v));
      const data = await res.json();
      return (emailState[v] = data.ok ? { ok: true } : { ok: false, reason: data.reason || "domain" });
    } catch (e) {
      return { ok: true }; // check unavailable — don't block
    }
  }

  function showEmailResult(input, field, r) {
    if (r.ok) { hint(field, ""); input.removeAttribute("aria-invalid"); return; }
    input.setAttribute("aria-invalid", "true");
    if (r.reason === "typo") {
      const span = el("span", null, "Did you mean ");
      const fix = el("button", "addr__manual-link", r.fix);
      fix.type = "button";
      fix.addEventListener("click", () => { input.value = r.fix; showEmailResult(input, field, { ok: true }); });
      span.append(fix, document.createTextNode("? Tap to fix it" + (r.soft ? " — or press Send again if yours is right." : ".")));
      hint(field, span, "warn");
    } else if (r.reason === "format") {
      hint(field, "That doesn't look like a full email address (name@example.com).", "warn");
    } else {
      hint(field, "That email's domain (after the @) doesn't receive mail — please double-check it.", "warn");
    }
  }

  function wireEmail(input, field) {
    input.setAttribute("autocomplete", "email");
    input.setAttribute("inputmode", "email");
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("spellcheck", "false");
    input.addEventListener("blur", async () => {
      if (!input.value.trim()) return;
      showEmailResult(input, field, await checkEmail(input.value));
    });
    input.addEventListener("input", () => { hint(field, ""); input.removeAttribute("aria-invalid"); });
  }

  function phoneDigits(v) {
    let d = v.replace(/\D/g, "");
    if (d.length === 11 && d[0] === "1") d = d.slice(1);
    return d;
  }
  function wirePhone(input, field) {
    input.setAttribute("autocomplete", "tel");
    input.setAttribute("inputmode", "tel");
    input.addEventListener("blur", () => {
      const d = phoneDigits(input.value);
      if (d.length === 10) {
        input.value = "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6);
        hint(field, "");
      } else if (input.value.trim()) {
        hint(field, "Please enter a 10-digit phone number.", "warn");
      }
    });
    input.addEventListener("input", () => hint(field, ""));
  }

  // Returns the element to fix, or null when everything checks out.
  async function validateContact() {
    const name = document.getElementById("qf_name");
    if (name && !name.value.trim()) return name;

    const email = document.getElementById("qf_email");
    if (email) {
      const r = await checkEmail(email.value);
      if (!r.ok && r.soft && r.warned) {
        // They saw "did you mean…" and kept it — their call (e.g. a real small domain).
      } else {
        showEmailResult(email, email.parentNode, r);
        if (!r.ok) { r.warned = true; return email; }
      }
    }

    const phone = document.getElementById("qf_phone");
    if (phone && phoneDigits(phone.value).length !== 10) {
      hint(phone.parentNode, "Please enter a 10-digit phone number.", "warn");
      return phone;
    }

    const search = document.getElementById("qf_address_search");
    if (search) {
      const field = search.closest(".quote__field");
      if (addr.manual) {
        const st = document.getElementById("qf_addr_street");
        const lot = document.getElementById("qf_addr_lot").checked;
        const city = document.getElementById("qf_addr_city");
        const zip = document.getElementById("qf_addr_zip");
        if (!lot && !/^\d+\S*\s+\S+/.test(st.value.trim())) {
          hint(field, "Please enter the house number and street (or tick “New lot”).", "warn");
          return st;
        }
        if (lot && !st.value.trim() && !city.value.trim()) { hint(field, "Please tell us the road and town of the lot.", "warn"); return st; }
        if (!city.value.trim()) { hint(field, "Please enter the city or town.", "warn"); return city; }
        if (!/^\d{5}$/.test(zip.value.trim())) { hint(field, "Please enter the 5-digit ZIP code.", "warn"); return zip; }
        hint(field, "");
      } else if (!addr.picked) {
        hint(field, "Please pick your address from the list as you type — or tap “Enter it yourself”.", "warn");
        return search;
      }
    }
    return null;
  }

  // Every request lands on PSI's Contacts list (best-effort; never blocks).
  function saveLead(project) {
    try {
      fetch(APP + "/api/public/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        keepalive: true,
        body: JSON.stringify({
          name: state.intake.name || "",
          email: state.intake.email || "",
          phone: state.intake.phone || "",
          address: state.intake.address || "",
          zip: state.intake.zip || "",
          project: project || "",
          updates: !!state.intake.updates,
          botcheck: "",
        }),
      }).catch(() => {});
    } catch (e) {}
  }

  // ---------------- Photo / video upload ----------------
  function escapeHtml(t) {
    return String(t).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function randomId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  // Phone photos are often 4–12 MB. Shrinking them to ~2400px keeps them
  // sharp enough to estimate from while uploading several times faster on
  // mobile data. Anything the browser cannot decode (e.g. HEIC outside
  // Safari) is sent as-is.
  function shrinkImage(file) {
    return new Promise((resolve) => {
      if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || file.size < 1.5 * 1024 * 1024) {
        return resolve(file);
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 2400;
        const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => {
          if (!b || b.size >= file.size) return resolve(file);
          resolve(new File([b], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }));
        }, "image/jpeg", 0.85);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  async function uploadMedia(files, onProgress) {
    const folder = "submissions/" + new Date().toISOString().slice(0, 10) + "-" + randomId();
    const links = [];
    const missed = [];
    for (let i = 0; i < files.length; i++) {
      onProgress(i + 1, files.length);
      let f = files[i];
      try {
        if (f.type.startsWith("image/")) f = await shrinkImage(f);
        if (f.size > MEDIA.maxBytes) { missed.push(files[i].name); continue; }
        const safe = (f.name || "file").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80);
        const path = folder + "/" + String(i + 1).padStart(2, "0") + "-" + safe;
        const res = await fetch(MEDIA.url + "/storage/v1/object/" + MEDIA.bucket + "/" + path, {
          method: "POST",
          headers: {
            apikey: MEDIA.key,
            Authorization: "Bearer " + MEDIA.key,
            "Content-Type": f.type || "application/octet-stream",
            "x-upsert": "false",
          },
          body: f,
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        links.push(MEDIA.url + "/storage/v1/object/public/" + MEDIA.bucket + "/" + path);
      } catch (e) {
        missed.push(files[i].name);
      }
    }
    return { links, missed };
  }

  // A landing page can open straight onto its own trade, skipping the
  // gateway. The flow key comes from ?flow= on the URL (an ad can link to
  // contact.html?flow=kitchen) or from data-flow on the mount point (the
  // service pages set it). An unknown key just falls back to the gateway.
  const preset =
    new URLSearchParams(location.search).get("flow") || root.dataset.flow;
  if (preset && DATA.flows[preset]) {
    state.flowKey = preset;
    state.gatewayChoice = DATA.flows[preset].title;
    state.stage = "flow";
  }

  render();
})();
