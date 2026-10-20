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

        /** An answer is read from its start: a long answer is scrolled to its first line, a short one to the bottom. */
        function scrollToAnswer(bubble) {
            var offset = bubble.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
            if (bubble.offsetHeight > list.clientHeight - 16) list.scrollTop += offset;
            else scrollDown();
        }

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
            if (result && result.document && result.document.doctype && (result.document.qbo_id || result.document.id)) {
                addDocumentButtons(b, result.document);
            }
            scrollToAnswer(b);
        }

        function showError(err) {
            setBusy(false);
            var b = addBubble("nz-agent nz-error", escapeHtml((err && err.message) || "Something went wrong. Please try again."));
            if (err && err.reconnect) {
                var open = el("button", "nz-export", "Open QuickBooks companies");
                open.type = "button";
                open.onclick = function () { loadStatus(false); settingsPanel.hidden = false; };
                b.appendChild(open);
            }
        }

        function openRecord(doc) {
            call("open_url", { doctype: doc.doctype, id: doc.id, qbo_id: doc.qbo_id }).then(function (data) {
                if (data.url) window.open(data.url, "_blank", "noopener");
            }, showError);
        }

        var PDF_TYPES = ["Invoice", "Estimate", "SalesReceipt", "CreditMemo", "PurchaseOrder"];
        var EMAIL_TYPES = ["Invoice", "Estimate", "SalesReceipt", "CreditMemo", "PurchaseOrder"];
        var DOC_LABELS = { Invoice: "invoice", Estimate: "estimate", SalesReceipt: "sales receipt", CreditMemo: "credit memo", PurchaseOrder: "purchase order" };

        // Under a single document: open it in QuickBooks, download QuickBooks' PDF, or have QuickBooks email it.
        function addDocumentButtons(bubble, doc) {
            var open = el("button", "nz-export", "Open in QuickBooks");
            open.type = "button";
            open.onclick = function () { openRecord(doc); };
            bubble.appendChild(open);
            if (!doc.qbo_id) return;
            if (PDF_TYPES.indexOf(doc.doctype) !== -1) {
                var pdf = el("a", "nz-export", "Download PDF");
                pdf.href = API + "pdf?doctype=" + encodeURIComponent(doc.doctype) + "&qbo_id=" + encodeURIComponent(doc.qbo_id);
                bubble.appendChild(pdf);
            }
            if (EMAIL_TYPES.indexOf(doc.doctype) !== -1) {
                var label = DOC_LABELS[doc.doctype] || "document";
                var recipient = doc.doctype === "PurchaseOrder" ? "vendor" : "customer";
                var email = el("button", "nz-export", "Email " + label + " to " + recipient);
                email.type = "button";
                email.onclick = function () {
                    if (email.getAttribute("data-confirm") !== "1") {
                        email.setAttribute("data-confirm", "1");
                        email.textContent = "Click again to send the " + label + " from QuickBooks";
                        return;
                    }
                    email.disabled = true;
                    call("email", { doctype: doc.doctype, qbo_id: doc.qbo_id }).then(function (r) {
                        email.textContent = "Sent" + (r.sent_to ? " to " + r.sent_to : "");
                    }, function (err) { email.disabled = false; showError(err); });
                };
                bubble.appendChild(email);
            }
        }

        // A long question runs in several short requests: while the server
        // answers "working", continue the same turn until the answer is final.
        function untilFinal(result) {
            if (result && result.status === "working" && result.turnId) {
                return call("continue", { turn_id: result.turnId }).then(untilFinal);
            }
            return result;
        }

        function send(text, showAsUser) {
            text = (text || "").trim();
            if (!text || busy) return;
            if (showAsUser !== false) addBubble("nz-user", escapeHtml(text));
            input.value = "";
            setBusy(true);
            call("send", { prompt: text, previous_turn_id: lastTurnId, can_continue: true }).then(untilFinal).then(showResult, showError);
        }

        // A "Show more" button carries the exact next call ({tool, args}), so it
        // goes straight to the relay's next page without asking the AI again.
        function nextPage(btn) {
            if (busy) return;
            var query;
            try { query = JSON.parse(btn.getAttribute("data-query")); } catch (e) { return send(btn.getAttribute("data-action"), true); }
            setBusy(true);
            call("next_page", { tool: query.tool, args: query.args, can_continue: true }).then(untilFinal).then(showResult, showError);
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

        // ---------- settings: companies, the Noviz AI key ----------
        var companiesBox, keySection, keyIntro, keyInput, subscribeLink, addDialog, accountLine;
        var SUBSCRIBE_URL = "https://noviz.in/erpnext-plugin-checkout.html?platform=quickbooks";

        function c2qbButton() {
            var a = el("a", "nz-intuit-btn nz-c2qb");
            a.href = "connect";
            a.setAttribute("aria-label", "Connect to QuickBooks");
            return a;
        }

        /** Add company: a dialog with the Connect to QuickBooks button (Intuit's accountant-ready pattern). */
        function buildAddDialog() {
            var overlay = el("div", "nz-dialog-overlay");
            overlay.hidden = true;
            var dialog = el("div", "nz-dialog");
            dialog.setAttribute("role", "dialog");
            dialog.setAttribute("aria-modal", "true");
            dialog.setAttribute("aria-label", "Add a QuickBooks company");
            var head = el("div", "nz-dialog-head");
            head.appendChild(el("h3", null, "Add a QuickBooks company"));
            var close = el("button", "nz-dialog-close", "\u00d7");
            close.type = "button";
            close.setAttribute("aria-label", "Close");
            close.onclick = function () { overlay.hidden = true; };
            head.appendChild(close);
            dialog.appendChild(head);
            dialog.appendChild(el("p", null, "Choose the QuickBooks Online company on the next screen and authorize Noviz AI."));
            dialog.appendChild(c2qbButton());
            overlay.appendChild(dialog);
            overlay.onclick = function (e) { if (e.target === overlay) overlay.hidden = true; };
            document.addEventListener("keydown", function (e) { if (e.key === "Escape") overlay.hidden = true; });
            return overlay;
        }

        function buildSettings() {
            var panel = el("div", "nz-settings");
            panel.hidden = true;
            accountLine = el("p", "nz-settings-note nz-account-line", "");
            panel.appendChild(accountLine);
            var companiesHead = el("div", "nz-settings-head");
            companiesHead.appendChild(el("h3", null, "QuickBooks companies"));
            panel.appendChild(companiesHead);
            companiesBox = el("div", "nz-companies");
            panel.appendChild(companiesBox);

            keySection = el("div", "nz-key-section");
            keySection.appendChild(el("h3", null, "Noviz AI key"));
            keyIntro = el("p", null, "");
            keySection.appendChild(keyIntro);
            subscribeLink = el("a", "nz-new", "Subscribe: USD 45 per month");
            subscribeLink.href = SUBSCRIBE_URL;
            subscribeLink.target = "_blank";
            subscribeLink.rel = "noopener";
            subscribeLink.style.marginBottom = "8px";
            keySection.appendChild(subscribeLink);
            panel.appendChild(keySection);
            var row = el("div", "nz-settings-row");
            keyInput = el("input");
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
            keySection.appendChild(row);

            panel.appendChild(el("p", "nz-settings-note", "Sign out (top right) ends your Noviz AI session only; your QuickBooks companies stay connected. Disconnect from QuickBooks removes Noviz AI's access to that company; your QuickBooks data is not changed."));
            var support = el("p", "nz-settings-note");
            support.innerHTML = 'Need help? Email <a href="mailto:support@noviz.in">support@noviz.in</a>. If an error shows a QuickBooks reference, include it.';
            panel.appendChild(support);
            return panel;
        }

        /**
         * Before any connection: the Connect to QuickBooks button. Once a company
         * is connected the button is hidden: each company is listed with its
         * Disconnect from QuickBooks button, and Add company opens the dialog
         * with Connect to QuickBooks for another company.
         */
        function renderCompanies() {
            accountLine.textContent = "Signed in as " + (status.email || status.user_name) +
                (status.signed_in_with === "noviz" ? " (Noviz account)" : " (Intuit)") +
                (status.subscription_ends_at ? " · Noviz AI subscription until " + formatDate(status.subscription_ends_at) : "");
            companiesBox.innerHTML = "";
            addDialog.hidden = true;
            var companies = status.companies || [];
            if (!companies.length) {
                companiesBox.appendChild(el("p", "nz-settings-note", "No QuickBooks company is connected. Connect your QuickBooks Online company to start."));
                companiesBox.appendChild(c2qbButton());
            } else {
                var table = el("div", "nz-company-table");
                var headRow = el("div", "nz-company nz-company-headrow");
                ["Company", "Status", "Last opened", ""].forEach(function (h) { headRow.appendChild(el("span", null, h)); });
                table.appendChild(headRow);
                companies.forEach(function (c) { table.appendChild(companyRow(c)); });
                companiesBox.appendChild(table);
                var add = el("button", "nz-new nz-add-company", "+ Add company");
                add.type = "button";
                add.onclick = function () { addDialog.hidden = false; };
                companiesBox.appendChild(add);
            }

            function companyRow(c) {
                var row = el("div", "nz-company");
                var current = c.realm_id === status.realm_id;
                row.appendChild(el("span", "nz-company-name", c.company_name || ("Company " + c.realm_id)));
                row.appendChild(el("span", "nz-company-status", current ? "Connected \u00b7 open" : "Connected"));
                row.appendChild(el("span", "nz-company-date", c.last_used_at ? formatDate(c.last_used_at) : ""));
                var actions = el("span", "nz-company-actions");
                if (!current) {
                    var open = el("button", "nz-new", "Open");
                    open.type = "button";
                    open.onclick = function () { switchCompany(c.realm_id); };
                    actions.appendChild(open);
                }
                var disconnect = el("button", "nz-new nz-danger", "Disconnect from QuickBooks");
                disconnect.type = "button";
                disconnect.onclick = function () {
                    if (disconnect.getAttribute("data-confirm") !== "1") {
                        disconnect.setAttribute("data-confirm", "1");
                        disconnect.textContent = "Click again to disconnect";
                        return;
                    }
                    disconnect.disabled = true;
                    call("disconnect", { realm_id: c.realm_id }).then(function () {
                        if (current) justDisconnected = true;
                        loadStatus(current);
                    }, function (err) {
                        disconnect.disabled = false;
                        disconnect.removeAttribute("data-confirm");
                        disconnect.textContent = "Disconnect from QuickBooks";
                        showError(err);
                    });
                };
                actions.appendChild(disconnect);
                row.appendChild(actions);
                return row;
            }
            keySection.hidden = !status.connected;
            subscribeLink.hidden = !status.connected;
            keyIntro.textContent = status.trial_ends_at
                ? "Your free trial runs until " + formatDate(status.trial_ends_at) + ". After subscribing, enter the key from your email here."
                : "Enter the key from your noviz.in account. It is stored encrypted for this QuickBooks company.";
            // a saved key shows as dots; the key itself never comes back to the page
            keyInput.placeholder = status.configured ? "••••••••••••••••••••" : "Noviz AI key";
        }

        function switchCompany(realmId) {
            if (busy) return;
            call("switch", { realm_id: realmId }).then(function () { settingsPanel.hidden = true; loadStatus(true); }, showError);
        }

        function formatDate(iso) {
            try { return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }); } catch (e) { return iso; }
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
        var companySelect = el("select", "nz-new nz-company-select");
        companySelect.setAttribute("aria-label", "QuickBooks company");
        companySelect.hidden = true;
        companySelect.onchange = function () { switchCompany(companySelect.value); };
        actions.appendChild(companySelect);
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
        helpLink.href = "mailto:support@noviz.in?subject=" + encodeURIComponent("Noviz AI: support");
        var signOutBtn = el("button", "nz-new", "Sign out");
        signOutBtn.type = "button";
        signOutBtn.title = "Sign out of Noviz AI. Your QuickBooks companies stay connected.";
        signOutBtn.onclick = function () { call("logout", {}).then(function () { window.location.href = "./?signed_out=1"; }, showError); };
        actions.appendChild(newBtn);
        actions.appendChild(settingsBtn);
        actions.appendChild(helpLink);
        actions.appendChild(signOutBtn);
        header.appendChild(actions);

        addDialog = buildAddDialog();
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
        root.appendChild(addDialog);
        container.appendChild(root);

        var justDisconnected = /[?&]disconnected=1/.test(window.location.search);

        function welcome() {
            if (!status) return;
            if (!status.connected) {
                // No company open: the companies list (Connect to QuickBooks, or Add company) opens above the chat.
                var text = justDisconnected
                    ? "Noviz AI is disconnected from your QuickBooks company. Your QuickBooks data has not been changed. You can connect again at any time."
                    : (status.companies || []).length
                        ? "Open one of your QuickBooks companies above, or add another company."
                        : "Welcome " + status.user_name + ". Connect your QuickBooks Online company above to start your free trial.";
                addBubble("nz-agent", renderMarkdown(text));
                settingsPanel.hidden = false;
                return;
            }
            if (status.configured) {
                var trial = status.trial_ends_at ? " Your free trial runs until **" + formatDate(status.trial_ends_at) + "**." : "";
                addBubble("nz-agent", renderMarkdown(
                    "Hello " + status.user_name + ". I can find, analyse, create and update records in QuickBooks " +
                    "for " + (status.company_name || "your company") + "." + trial + " What would you like to do?"
                ));
            } else {
                addBubble("nz-agent", renderMarkdown(
                    "QuickBooks is connected. To continue, subscribe to Noviz AI (USD 45 per month) at noviz.in and enter your Noviz AI key under **Settings**."
                ));
                settingsPanel.hidden = false;
            }
        }

        function loadStatus(greet) {
            call("status").then(function (s) {
                status = s;
                var trial = s.trial_ends_at ? " · Free trial until " + formatDate(s.trial_ends_at) : "";
                subtitle.textContent = (s.company_name ? s.company_name + " · " : "") + "QuickBooks Online" +
                    (s.environment === "sandbox" ? " (sandbox)" : "") + trial;
                var companies = s.companies || [];
                companySelect.innerHTML = "";
                companies.forEach(function (c) {
                    var o = el("option", null, c.company_name || ("Company " + c.realm_id));
                    o.value = c.realm_id;
                    if (c.realm_id === s.realm_id) o.selected = true;
                    companySelect.appendChild(o);
                });
                companySelect.hidden = companies.length < 2;
                renderCompanies();
                if (greet) { list.innerHTML = ""; lastTurnId = null; welcome(); }
                justDisconnected = false;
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
