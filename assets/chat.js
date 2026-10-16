/* Noviz AI chat for QuickBooks: the same behaviour and look as the Noviz AI
 * chat in ERPNext, Business Central and Odoo. The page talks to this
 * server's chat API (app/api/*); every data call then runs against the
 * connected QuickBooks company. */
(function () {
    "use strict";

    var API = "app/api/";
    var THINKING_STAGES = [
        "Thinking…",
        "Fetching your QuickBooks data…",
        "Reasoning over the results…",
        "Checking the numbers…",
        "Putting your answer together…",
    ];
    var LOGO_SVG =
        '<svg class="nz-logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/>' +
        '<path d="M19 15l.8 1.9 1.9.8-1.9.8L19 20.4l-.8-1.9-1.9-.8 1.9-.8z"/></svg>';

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    }

    function inline(s) {
        return s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
    }

    // Small, safe markdown: escape first, then **bold**, `code`, bullets, line breaks.
    function renderMarkdown(text) {
        var out = [];
        var inList = false;
        escapeHtml(text || "").split(/\r?\n/).forEach(function (line) {
            var m = line.match(/^\s*[-*]\s+(.*)$/);
            if (m) {
                if (!inList) { out.push("<ul>"); inList = true; }
                out.push("<li>" + inline(m[1]) + "</li>");
            } else {
                if (inList) { out.push("</ul>"); inList = false; }
                if (line.trim() !== "") out.push("<p>" + inline(line) + "</p>");
            }
        });
        if (inList) out.push("</ul>");
        return out.join("");
    }

    // The relay's HTML (tables, cards, charts) is server-rendered and escaped;
    // scripts and inline event handlers are still stripped before showing it.
    function sanitize(html) {
        var tpl = document.createElement("template");
        tpl.innerHTML = html || "";
        tpl.content.querySelectorAll("script, iframe, object, embed").forEach(function (n) { n.remove(); });
        tpl.content.querySelectorAll("*").forEach(function (n) {
            Array.prototype.slice.call(n.attributes).forEach(function (a) {
                if (/^on/i.test(a.name)) n.removeAttribute(a.name);
                if ((a.name === "href" || a.name === "src") && /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name);
            });
        });
        return tpl.innerHTML;
    }

    function call(path, body) {
        return fetch(API + path, {
            method: body === undefined ? "GET" : "POST",
            headers: body === undefined ? {} : { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
            credentials: "same-origin",
        }).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (data) {
                if (response.ok) return data;
                var err = new Error(data.error || "Something went wrong. Please try again.");
                err.reconnect = !!data.reconnect;
                throw err;
            });
        });
    }

    function createChat(container) {
        var list, input, sendBtn, newBtn, settingsBtn, settingsPanel, subtitle;
        var busy = false;
        var stopThinking = null;
        var lastTurnId = null;
        var status = null;

        function scrollDown() { list.scrollTop = list.scrollHeight; }

        function addBubble(cls, html) {
            var b = el("div", "nz-msg " + cls);
            b.innerHTML = html;
            list.appendChild(b);
            scrollDown();
            return b;
        }

        // The answer bubble starts as a staged "thinking" indicator; the stages are
        // the phases a question really passes through, shown on a timer.
        function startThinking() {
            var bubble = addBubble("nz-agent nz-pending", "");
            var wrap = el("span", "nz-thinking");
            wrap.appendChild(el("span", "nz-thinking-dot"));
            var label = el("span", "nz-thinking-label", THINKING_STAGES[0]);
            wrap.appendChild(label);
            bubble.appendChild(wrap);
            var i = 0;
            var timer = setInterval(function () {
                i = (i + 1) % THINKING_STAGES.length;
                label.style.opacity = 0;
                setTimeout(function () { label.textContent = THINKING_STAGES[i]; label.style.opacity = 1; }, 200);
            }, 2600);
            return function () { clearInterval(timer); };
        }

        function setBusy(on) {
            busy = !!on;
            sendBtn.disabled = busy;
            newBtn.disabled = busy;
            input.disabled = busy;
            if (busy && !stopThinking) {
                stopThinking = startThinking();
            } else if (!busy) {
                if (stopThinking) { stopThinking(); stopThinking = null; }
                var p = list.querySelector(".nz-pending");
                if (p) p.remove();
                input.focus();
            }
        }

        function showResult(result) {
            setBusy(false);
            if (result && result.turnId) lastTurnId = result.turnId;
            var b = addBubble("nz-agent", renderMarkdown((result && result.reply) || "No reply received."));
            if (result && result.html) {
                b.insertAdjacentHTML("beforeend", sanitize(result.html));
                var exp = el("button", "nz-export nz-print-export", "Export PDF");
                exp.type = "button";
                b.appendChild(exp);
            }
            if (result && result.document && result.document.doctype && result.document.id) {
                var open = el("button", "nz-export", "Open in QuickBooks");
                open.type = "button";
                open.onclick = function () { openRecord(result.document.doctype, result.document.id); };
                b.appendChild(open);
            }
            scrollDown();
        }

        function showError(err) {
            setBusy(false);
            var b = addBubble("nz-agent nz-error", escapeHtml((err && err.message) || "Something went wrong. Please try again."));
            if (err && err.reconnect) {
                var a = el("a", "nz-export", "Connect to QuickBooks");
                a.href = "connect";
                b.appendChild(a);
            }
        }

        function openRecord(doctype, id) {
            call("open_url", { doctype: doctype, id: id }).then(function (data) {
                if (data.url) window.open(data.url, "_blank", "noopener");
            }, showError);
        }

        function send(text, showAsUser) {
            text = (text || "").trim();
            if (!text || busy) return;
            if (showAsUser !== false) addBubble("nz-user", escapeHtml(text));
            input.value = "";
            setBusy(true);
            call("send", { prompt: text, previous_turn_id: lastTurnId }).then(showResult, showError);
        }

        // A "Show more" button carries the exact next call ({tool, args}), so it
        // goes straight to the relay's next page without asking the AI again.
        function nextPage(btn) {
            if (busy) return;
            var query;
            try { query = JSON.parse(btn.getAttribute("data-query")); } catch (e) { return send(btn.getAttribute("data-action"), true); }
            setBusy(true);
            call("next_page", { tool: query.tool, args: query.args }).then(showResult, showError);
        }

        // Export PDF prints just this answer (the browser's own save as PDF).
        function printOnly(msg) {
            msg.classList.add("nz-print-this");
            var cleanup = function () {
                msg.classList.remove("nz-print-this");
                window.removeEventListener("afterprint", cleanup);
            };
            window.addEventListener("afterprint", cleanup);
            window.print();
        }

        function onListClick(e) {
            var t = e.target;
            var nextBtn = t.closest(".erp-agent-next-page[data-query]");
            if (nextBtn) { e.preventDefault(); return nextPage(nextBtn); }
            var actionBtn = t.closest("button[data-action]");
            if (actionBtn) { e.preventDefault(); return send(actionBtn.getAttribute("data-action"), actionBtn.getAttribute("data-hidden") !== "1"); }
            var printBtn = t.closest(".nz-print-export");
            if (printBtn) { e.preventDefault(); return printOnly(printBtn.closest(".nz-msg")); }
        }

        // ---------- settings: the Noviz AI key, disconnect, sign out ----------
        function buildSettings() {
            var panel = el("div", "nz-settings");
            panel.hidden = true;
            panel.appendChild(el("h3", null, "Noviz AI key"));
            panel.appendChild(el("p", null, "Enter the key from your noviz.in account. It is stored encrypted for this QuickBooks company."));
            var row = el("div", "nz-settings-row");
            var keyInput = el("input");
            keyInput.type = "password";
            keyInput.autocomplete = "off";
            keyInput.placeholder = "Noviz AI key";
            var save = el("button", "nz-new", "Save key");
            save.type = "button";
            save.onclick = function () {
                save.disabled = true;
                call("settings", { relay_key: keyInput.value }).then(function () {
                    keyInput.value = "";
                    panel.hidden = true;
                    save.disabled = false;
                    loadStatus(true);
                }, function (err) { save.disabled = false; showError(err); });
            };
            row.appendChild(keyInput);
            row.appendChild(save);
            panel.appendChild(row);

            var account = el("div", "nz-settings-row");
            account.style.marginTop = "12px";
            var logout = el("button", "nz-new", "Sign out");
            logout.type = "button";
            logout.onclick = function () { call("logout", {}).then(function () { window.location.href = "./"; }); };
            var disconnect = el("button", "nz-new nz-danger", "Disconnect QuickBooks");
            disconnect.type = "button";
            disconnect.onclick = function () {
                if (disconnect.getAttribute("data-confirm") !== "1") {
                    disconnect.setAttribute("data-confirm", "1");
                    disconnect.textContent = "Click again to disconnect";
                    return;
                }
                call("disconnect", {}).then(function () { window.location.href = "disconnected"; }, showError);
            };
            account.appendChild(logout);
            account.appendChild(disconnect);
            panel.appendChild(account);
            var note = el("p", "nz-settings-note", "Disconnecting removes Noviz AI's access to this QuickBooks company. Your QuickBooks data is not changed.");
            panel.appendChild(note);
            var support = el("p", "nz-settings-note");
            support.innerHTML = 'Need help? Email <a href="mailto:support@noviz.in">support@noviz.in</a>. If an error shows a QuickBooks reference, include it.';
            panel.appendChild(support);
            return panel;
        }

        var root = el("div", "nz-root");
        var header = el("div", "nz-header");
        header.insertAdjacentHTML("beforeend", LOGO_SVG);
        var headerText = el("div", "nz-header-text");
        headerText.appendChild(el("div", "nz-title", "Noviz AI"));
        subtitle = el("div", "nz-subtitle", "AI agent for your QuickBooks data");
        headerText.appendChild(subtitle);
        header.appendChild(headerText);
        var actions = el("div", "nz-header-actions");
        newBtn = el("button", "nz-new", "New conversation");
        newBtn.type = "button";
        newBtn.onclick = function () {
            if (busy) return;
            list.innerHTML = "";
            lastTurnId = null;
            welcome();
        };
        settingsBtn = el("button", "nz-new", "Settings");
        settingsBtn.type = "button";
        settingsBtn.onclick = function () { settingsPanel.hidden = !settingsPanel.hidden; };
        var helpLink = el("a", "nz-new", "Help & support");
        helpLink.href = "mailto:support@noviz.in?subject=" + encodeURIComponent("Noviz AI for QuickBooks: support");
        actions.appendChild(newBtn);
        actions.appendChild(settingsBtn);
        actions.appendChild(helpLink);
        header.appendChild(actions);

        settingsPanel = buildSettings();
        list = el("div", "nz-list");
        list.addEventListener("click", onListClick);

        var composer = el("div", "nz-composer");
        input = el("textarea", "nz-input");
        input.rows = 2;
        input.placeholder = "Ask about your QuickBooks data…";
        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input.value); }
        });
        sendBtn = el("button", "nz-send", "Send");
        sendBtn.type = "button";
        sendBtn.onclick = function () { send(input.value); };
        composer.appendChild(input);
        composer.appendChild(sendBtn);

        root.appendChild(header);
        root.appendChild(settingsPanel);
        root.appendChild(list);
        root.appendChild(composer);
        container.appendChild(root);

        function welcome() {
            if (!status) return;
            if (!status.connected) {
                var b = addBubble("nz-agent", renderMarkdown(
                    "This QuickBooks company is not connected to Noviz AI. Connect it to start."
                ));
                var connect = el("a", "nz-export", "Connect to QuickBooks");
                connect.href = "connect";
                b.appendChild(connect);
                return;
            }
            if (status.configured) {
                addBubble("nz-agent", renderMarkdown(
                    "Hello " + status.user_name + ". I can find, analyse, create and update records in QuickBooks " +
                    "for " + (status.company_name || "your company") + ". What would you like to do?"
                ));
            } else {
                addBubble("nz-agent", renderMarkdown(
                    "QuickBooks is connected. To start, get a Noviz AI key at **noviz.in** and enter it under **Settings**."
                ));
                settingsPanel.hidden = false;
            }
        }

        function loadStatus(greet) {
            call("status").then(function (s) {
                status = s;
                subtitle.textContent = (s.company_name ? s.company_name + " · " : "") + "QuickBooks Online" +
                    (s.environment === "sandbox" ? " (sandbox)" : "");
                if (greet) { list.innerHTML = ""; lastTurnId = null; welcome(); }
            }, function (err) {
                if (err.reconnect) { window.location.href = "./"; return; }
                showError(err);
            });
        }

        loadStatus(true);
        input.focus();
    }

    document.addEventListener("DOMContentLoaded", function () {
        createChat(document.getElementById("nz-chat"));
    });
})();
