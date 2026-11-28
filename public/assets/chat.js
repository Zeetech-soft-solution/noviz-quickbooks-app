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
        var list, input, sendBtn, attachBtn, fileInput, cameraBtn, cameraInput, plusBtn, menu, newBtn, settingsBtn, settingsPanel, subtitle;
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
            plusBtn.disabled = busy;
            if (busy) closeMenu();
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
            // A noviz.in address in the message (where to get or renew a key) is a link.
            var text = escapeHtml((err && err.message) || "Something went wrong. Please try again.")
                .replace(/https:\/\/noviz\.in\/[^\s<]*[^\s<.,]/g, function (url) { return '<a href="' + url + '" target="_blank" rel="noopener">' + url + "</a>"; });
            var b = addBubble("nz-agent nz-error", text);
            if (err && err.reconnect) {
                var open = el("button", "nz-export", "Open QuickBooks companies");
                open.type = "button";
                open.onclick = function () { loadStatus(false); showCompanies(true); };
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
            input.style.height = "";
            setBusy(true);
            call("send", { prompt: text, previous_turn_id: lastTurnId, can_continue: true }).then(untilFinal).then(showResult, showError);
        }

        // Attach (📎): a photo or PDF of a document is read and answered like a question.
        // The text typed in the box, if any, goes with it as a note.
        var SCAN_IMAGE_MAX = 2 * 1024 * 1024, SCAN_PDF_MAX = 5 * 1024 * 1024;

        // A large photo (a phone camera's) is resized to a JPEG under 2 MB before it is sent.
        function fitImage(file) {
            return new Promise(function (resolve) {
                var url = URL.createObjectURL(file);
                var img = new Image();
                img.onload = function () {
                    var scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
                    var canvas = document.createElement("canvas");
                    canvas.width = Math.round(img.naturalWidth * scale);
                    canvas.height = Math.round(img.naturalHeight * scale);
                    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
                    URL.revokeObjectURL(url);
                    var qualities = [0.85, 0.7, 0.55, 0.4];
                    (function attempt(i) {
                        canvas.toBlob(function (blob) {
                            if (blob && (blob.size <= SCAN_IMAGE_MAX || i === qualities.length - 1)) {
                                resolve(new File([blob], (file.name || "photo").replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" }));
                            } else attempt(i + 1);
                        }, "image/jpeg", qualities[i]);
                    })(0);
                };
                img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
                img.src = url;
            });
        }

        function sendFile(file) {
            if (!file || busy) return;
            var isImage = /^image\//.test(file.type);
            var supported = ["image/jpeg", "image/png", "image/webp"].indexOf(file.type) !== -1;
            if (isImage && (!supported || file.size > SCAN_IMAGE_MAX)) {
                return fitImage(file).then(function (fitted) { sendChecked(fitted); });
            }
            sendChecked(file);
        }

        function sendChecked(file) {
            if (busy) return;
            var isPdf = file.type === "application/pdf";
            if (["image/jpeg", "image/png", "image/webp", "application/pdf"].indexOf(file.type) === -1) {
                return showError(new Error("Please attach a photo (JPEG, PNG or WebP) or a PDF."));
            }
            if (file.size > (isPdf ? SCAN_PDF_MAX : SCAN_IMAGE_MAX)) {
                return showError(new Error(isPdf ? "The PDF is too large (5 MB at most)." : "The image is too large (2 MB at most)."));
            }
            var note = (input.value || "").trim();
            var label = "[" + (isPdf ? "Attached PDF" : "Attached image") + ": " + file.name + "]";
            addBubble("nz-user", escapeHtml(note ? label + " " + note : label));
            input.value = "";
            input.style.height = "";
            setBusy(true);
            var headers = { "Content-Type": file.type, "X-Can-Continue": "1" };
            if (note) headers["X-Scan-Note"] = encodeURIComponent(note);
            if (lastTurnId) headers["X-Previous-Turn-Id"] = lastTurnId;
            fetch(API + "scan", { method: "POST", headers: headers, body: file, credentials: "same-origin" })
                .then(function (response) {
                    return response.json().catch(function () { return {}; }).then(function (data) {
                        if (response.ok) return data;
                        var err = new Error(data.error || "The document could not be read. Please try again.");
                        err.reconnect = !!data.reconnect;
                        throw err;
                    });
                })
                .then(untilFinal).then(showResult, showError);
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
        var companiesBox, keySection, keyIntro, keyInput, subscribeLink, addDialog, accountLine, companiesView, companiesBtn, addCompanyBtn, composer;
        var SUBSCRIBE_URL = "https://noviz.in/erpnext-plugin-checkout.html?platform=quickbooks&next=%2Fqb-api%2Fapp";

        function c2qbButton() {
            var a = el("a", "nz-intuit-btn nz-c2qb");
            a.href = "connect";
            a.setAttribute("aria-label", "Connect to QuickBooks");
            return a;
        }

        /** Add company: a window with the Connect to QuickBooks button (Intuit's accountant-ready pattern). */
        function buildAddDialog() {
            var overlay = el("div", "nz-dialog-overlay");
            overlay.hidden = true;
            var dialog = el("div", "nz-dialog");
            dialog.setAttribute("role", "dialog");
            dialog.setAttribute("aria-modal", "true");
            dialog.setAttribute("aria-label", "Connect Organization");
            var head = el("div", "nz-dialog-head");
            head.appendChild(el("h3", null, "Connect Organization"));
            var close = el("button", "nz-dialog-close", "\u00d7");
            close.type = "button";
            close.setAttribute("aria-label", "Close");
            close.onclick = function () { overlay.hidden = true; };
            head.appendChild(close);
            dialog.appendChild(head);
            var center = el("div", "nz-dialog-body");
            center.appendChild(c2qbButton());
            var how = el("details", "nz-howto");
            how.appendChild(el("summary", null, "How to connect with QuickBooks app?"));
            var steps = el("ol");
            ["Select Connect to QuickBooks and sign in with your Intuit account.",
             "Choose the QuickBooks Online company to connect.",
             "Select Connect to authorize Noviz AI. The company then appears in your list."].forEach(function (t) { steps.appendChild(el("li", null, t)); });
            how.appendChild(steps);
            center.appendChild(how);
            dialog.appendChild(center);
            overlay.appendChild(dialog);
            overlay.onclick = function (e) { if (e.target === overlay) overlay.hidden = true; };
            document.addEventListener("keydown", function (e) { if (e.key === "Escape") overlay.hidden = true; });
            return overlay;
        }

        /** The Companies page: every connected QuickBooks company, Add company, Disconnect from QuickBooks per company. */
        function buildCompaniesView() {
            var view = el("div", "nz-companies-view");
            view.hidden = true;
            var bar = el("div", "nz-companies-bar");
            var back = el("button", "nz-back", "\u2039 Back to chat");
            back.type = "button";
            back.onclick = function () { showCompanies(false); };
            bar.appendChild(back);
            var titleRow = el("div", "nz-companies-title");
            titleRow.appendChild(el("h2", null, "QuickBooks companies"));
            // Add company, with the how-to link above it (Intuit's accountant-ready example).
            addCompanyBtn = el("div", "nz-companies-actions");
            var howTo = el("button", "nz-howto-link", "How to add a company?");
            howTo.type = "button";
            howTo.onclick = function () { addDialog.hidden = false; addDialog.querySelector(".nz-howto").open = true; };
            addCompanyBtn.appendChild(howTo);
            var add = el("button", "nz-add-company", "+ Add company");
            add.type = "button";
            add.onclick = function () { addDialog.hidden = false; };
            addCompanyBtn.appendChild(add);
            titleRow.appendChild(addCompanyBtn);
            bar.appendChild(titleRow);
            view.appendChild(bar);
            companiesBox = el("div", "nz-companies");
            view.appendChild(companiesBox);
            view.appendChild(el("p", "nz-settings-note", "Disconnect from QuickBooks removes Noviz AI's access to that company; your QuickBooks data is not changed. Sign out ends your Noviz AI session only; your companies stay connected."));
            return view;
        }

        function showCompanies(on) {
            companiesView.hidden = !on;
            list.hidden = !!on;
            composer.hidden = !!on;
            if (on) settingsPanel.hidden = true;
            companiesBtn.classList.toggle("nz-active", !!on);
        }

        // ---------- settings: policy documents (Word / PDF per module or Common) ----------
        var POLICY_MODULES = [["common", "Common"], ["selling", "Sales"], ["buying", "Expenses and purchases"], ["accounting", "Accounting"], ["hr", "Payroll and employees"], ["stock", "Inventory"], ["projects", "Projects"], ["crm", "Customers"]];
        var policyList;

        function policyModuleLabel(key) {
            for (var i = 0; i < POLICY_MODULES.length; i++) if (POLICY_MODULES[i][0] === key) return POLICY_MODULES[i][1];
            return key;
        }

        function buildPolicyDocuments() {
            var section = el("div", "nz-key-section nz-policy-documents");
            section.appendChild(el("h3", null, "Policy documents"));
            section.appendChild(el("p", null, "Word or PDF documents per module, or Common, several per module. Noviz AI searches them when a task needs your company's policy or procedure. A file with the same name in the same module replaces the earlier version."));
            var row = el("div", "nz-settings-row");
            var moduleSelect = el("select");
            POLICY_MODULES.forEach(function (m) {
                var option = el("option", null, m[1]);
                option.value = m[0];
                moduleSelect.appendChild(option);
            });
            var fileInput = el("input");
            fileInput.type = "file";
            fileInput.accept = ".docx,.pdf";
            var upload = el("button", "nz-new", "Upload document");
            upload.type = "button";
            upload.onclick = function () {
                var file = fileInput.files && fileInput.files[0];
                if (!file) return showError(new Error("Please choose a Word (.docx) or PDF document."));
                upload.disabled = true;
                fetch(API + "policy_documents", {
                    method: "POST",
                    headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name), "X-Module": moduleSelect.value },
                    body: file,
                    credentials: "same-origin",
                }).then(function (response) {
                    return response.json().catch(function () { return {}; }).then(function (data) {
                        if (!response.ok) throw new Error(data.error || "The document could not be uploaded.");
                        return data;
                    });
                }).then(function () {
                    fileInput.value = "";
                    upload.disabled = false;
                    loadPolicyDocuments();
                }, function (err) { upload.disabled = false; showError(err); });
            };
            row.appendChild(moduleSelect);
            row.appendChild(fileInput);
            row.appendChild(upload);
            section.appendChild(row);
            policyList = el("div", "nz-policy-list");
            section.appendChild(policyList);
            return section;
        }

        function loadPolicyDocuments() {
            if (!policyList) return;
            policyList.textContent = "Loading documents...";
            call("policy_documents").then(function (data) {
                policyList.textContent = "";
                var docs = (data.documents || []).sort(function (a, b) {
                    return (policyModuleLabel(a.module) + a.filename).localeCompare(policyModuleLabel(b.module) + b.filename);
                });
                if (!docs.length) { policyList.appendChild(el("p", "nz-settings-note", "No policy documents yet.")); return; }
                var table = el("table", "nz-policy-table");
                var head = el("tr");
                ["Module", "Document", "Passages", "Updated", ""].forEach(function (h) { head.appendChild(el("th", null, h)); });
                table.appendChild(head);
                docs.forEach(function (d) {
                    var tr = el("tr");
                    tr.appendChild(el("td", null, policyModuleLabel(d.module)));
                    tr.appendChild(el("td", null, d.filename));
                    tr.appendChild(el("td", null, String(d.passages || 0)));
                    tr.appendChild(el("td", null, String(d.updated_at || "").replace("T", " ").slice(0, 16)));
                    var cell = el("td");
                    var remove = el("button", "nz-howto-link", "Remove");
                    remove.type = "button";
                    remove.onclick = function () {
                        if (!window.confirm("Remove " + d.filename + "? Noviz AI will no longer use it.")) return;
                        fetch(API + "policy_documents/" + encodeURIComponent(d.id), { method: "DELETE", credentials: "same-origin" })
                            .then(function () { loadPolicyDocuments(); }, showError);
                    };
                    cell.appendChild(remove);
                    tr.appendChild(cell);
                    table.appendChild(tr);
                });
                policyList.appendChild(table);
            }, function () { policyList.textContent = "Policy documents are available once a Noviz AI key is set."; });
        }

        // ---------- settings: Noviz AI users (who may use Noviz AI) ----------
        var usersBox;

        function buildChatUsers() {
            var section = el("div", "nz-key-section nz-chat-users");
            section.appendChild(el("h3", null, "Noviz AI users"));
            section.appendChild(el("p", null, "The users (by their Intuit email) who may use Noviz AI for this company, up to the users in your subscription. Until a list is saved, every user may ask. Only the company's admin, who connected it to Noviz AI, can change the list."));
            usersBox = el("div", "nz-policy-list");
            section.appendChild(usersBox);
            return section;
        }

        function loadChatUsers() {
            if (!usersBox) return;
            usersBox.textContent = "Loading users...";
            call("chat_users").then(function (data) { drawChatUsers(data, (data.users || []).slice()); },
                function () { usersBox.textContent = "Noviz AI users are available once a Noviz AI key is set."; });
        }

        function drawChatUsers(data, users) {
            usersBox.textContent = "";
            var count = users.length + (data.seats != null ? " of " + data.seats + " users in your subscription" : (users.length === 1 ? " user" : " users"));
            usersBox.appendChild(el("p", "nz-settings-note", count + (data.listed ? "" : " · no list saved yet: every user may ask")));
            var table = el("table", "nz-policy-table");
            users.forEach(function (u) {
                var tr = el("tr");
                tr.appendChild(el("td", null, u));
                var cell = el("td");
                if (data.can_edit) {
                    var remove = el("button", "nz-howto-link", "Remove");
                    remove.type = "button";
                    remove.onclick = function () { drawChatUsers(data, users.filter(function (x) { return x !== u; })); };
                    cell.appendChild(remove);
                }
                tr.appendChild(cell);
                table.appendChild(tr);
            });
            if (users.length) usersBox.appendChild(table);
            if (!data.can_edit) return;
            var row = el("div", "nz-settings-row");
            var input = el("input");
            input.type = "email";
            input.placeholder = "User's Intuit email";
            var add = el("button", "nz-howto-link", "Add");
            add.type = "button";
            add.disabled = data.seats != null && users.length >= data.seats;
            add.onclick = function () {
                var id = input.value.trim().toLowerCase();
                if (!id) return;
                if (users.indexOf(id) >= 0) return showError(new Error(id + " is already on the list."));
                drawChatUsers(data, users.concat([id]));
            };
            var save = el("button", "nz-new", "Save users");
            save.type = "button";
            save.onclick = function () {
                save.disabled = true;
                call("chat_users", { users: users }).then(function () { loadChatUsers(); },
                    function (err) { save.disabled = false; showError(err); });
            };
            row.appendChild(input);
            row.appendChild(add);
            row.appendChild(save);
            usersBox.appendChild(row);
        }

        function buildSettings() {
            var panel = el("div", "nz-settings");
            panel.hidden = true;
            accountLine = el("p", "nz-settings-note nz-account-line", "");
            panel.appendChild(accountLine);

            keySection = el("div", "nz-key-section");
            keySection.appendChild(el("h3", null, "Noviz AI key"));
            keyIntro = el("p", null, "");
            keySection.appendChild(keyIntro);
            subscribeLink = el("a", "nz-new", "Subscribe");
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

            panel.appendChild(buildPolicyDocuments());
            panel.appendChild(buildChatUsers());

            var support = el("p", "nz-settings-note");
            support.innerHTML = 'Need help? Email <a href="mailto:support@noviz.in">support@noviz.in</a>. If an error shows a QuickBooks reference, include it.';
            panel.appendChild(support);
            var legal = el("p", "nz-settings-note");
            legal.innerHTML = '<a href="https://noviz.in/privacy.html" target="_blank" rel="noopener">Privacy policy</a> \u00b7 <a href="https://noviz.in/terms.html" target="_blank" rel="noopener">Terms of service</a><br>Intuit and QuickBooks are registered trademarks of Intuit Inc. Used with permission.';
            panel.appendChild(legal);
            return panel;
        }

        /**
         * Before any connection: the Connect to QuickBooks button. Once a company
         * is connected the button is hidden: the companies are listed, each with
         * Disconnect from QuickBooks, and Add company opens the Connect window.
         */
        function renderCompanies() {
            accountLine.textContent = "Signed in as " + (status.email || status.user_name) +
                (status.signed_in_with === "noviz" ? " (Noviz account)" : " (Intuit)") +
                (status.subscription_ends_at ? " \u00b7 Noviz AI subscription until " + formatDate(status.subscription_ends_at) : "");
            companiesBox.innerHTML = "";
            addDialog.hidden = true;
            var companies = status.companies || [];
            addCompanyBtn.hidden = !companies.length;
            if (!companies.length) {
                var empty = el("div", "nz-companies-empty");
                empty.appendChild(el("p", null, "No QuickBooks company is connected yet. Connect your QuickBooks Online company to start."));
                empty.appendChild(c2qbButton());
                companiesBox.appendChild(empty);
            } else {
                var table = el("table", "nz-company-table");
                var thead = el("thead");
                var hr = el("tr");
                ["Company name", "Admin email", "Status", "Last used", "Action"].forEach(function (h) { hr.appendChild(el("th", null, h)); });
                thead.appendChild(hr);
                table.appendChild(thead);
                var tbody = el("tbody");
                companies.forEach(function (c) { tbody.appendChild(companyRow(c)); });
                table.appendChild(tbody);
                var scroller = el("div", "nz-table-scroll");
                scroller.appendChild(table);
                companiesBox.appendChild(scroller);
            }

            function companyRow(c) {
                var tr = el("tr");
                var current = c.realm_id === status.realm_id;
                var name = el("td", "nz-company-name", c.company_name || ("Company " + c.realm_id));
                if (current) name.appendChild(el("span", "nz-tag", "Open"));
                tr.appendChild(name);
                tr.appendChild(el("td", null, c.connected_by || "-"));
                tr.appendChild(el("td", "nz-company-status", "\u2713 Active"));
                tr.appendChild(el("td", null, c.last_used_at ? formatDate(c.last_used_at) : "-"));
                var actionsCell = el("td", "nz-company-actions");
                if (!current) {
                    var open = el("button", "nz-new", "Open");
                    open.type = "button";
                    open.onclick = function () { switchCompany(c.realm_id); };
                    actionsCell.appendChild(open);
                }
                var disconnect = el("button", "nz-link-danger", "Disconnect from QuickBooks");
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
                        showCompanies(false);
                        showError(err);
                    });
                };
                actionsCell.appendChild(disconnect);
                tr.appendChild(actionsCell);
                return tr;
            }
            keySection.hidden = !status.connected;
            subscribeLink.hidden = !status.connected;
            keyIntro.textContent = status.trial_ends_at
                ? "Your free trial runs until " + formatDateTime(status.trial_ends_at) + ". After subscribing at noviz.in, enter the key from your email here."
                : status.configured
                ? "Your Noviz AI key is saved for this QuickBooks company. Enter a new key here to replace it."
                : "You are not subscribed to Noviz AI. Subscribe at noviz.in; the key is emailed to you. Enter it here. It is stored encrypted for this QuickBooks company.";
            // a saved key shows as dots; the key itself never comes back to the page
            keyInput.placeholder = status.configured ? "••••••••••••••••••••" : "Noviz AI key";
        }

        function switchCompany(realmId) {
            if (busy) return;
            call("switch", { realm_id: realmId }).then(function () { settingsPanel.hidden = true; showCompanies(false); loadStatus(true); }, showError);
        }

        function formatDate(iso) {
            try { return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }); } catch (e) { return iso; }
        }
        // The free trial lasts a day, so its end shows the time as well.
        function formatDateTime(iso) {
            try { return new Date(iso).toLocaleString(undefined, { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (e) { return iso; }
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
            showCompanies(false);
            list.innerHTML = "";
            lastTurnId = null;
            welcome();
        };
        companiesBtn = el("button", "nz-new", "Companies");
        companiesBtn.type = "button";
        companiesBtn.onclick = function () { showCompanies(companiesView.hidden); };
        settingsBtn = el("button", "nz-new", "Settings");
        settingsBtn.type = "button";
        settingsBtn.onclick = function () { settingsPanel.hidden = !settingsPanel.hidden; if (!settingsPanel.hidden) { showCompanies(false); loadPolicyDocuments(); loadChatUsers(); } };
        // Support: a ticket for Noviz support (support.js), in place of the chat.
        var supportView = createSupportView(NovizSupportApi);
        var supportBtn = el("button", "nz-new", "Support");
        supportBtn.type = "button";
        supportBtn.onclick = function () {
            var toSupport = supportView.element.hidden;
            showCompanies(false);
            settingsPanel.hidden = true;
            supportView.element.hidden = !toSupport;
            list.hidden = toSupport;
            composer.hidden = toSupport;
            supportBtn.textContent = toSupport ? "Chat" : "Support";
            if (toSupport) supportView.open();
        };
        var helpLink = el("a", "nz-new", "Help & support");
        helpLink.href = "mailto:support@noviz.in?subject=" + encodeURIComponent("Noviz AI: support");
        var signOutBtn = el("button", "nz-new", "Sign out");
        signOutBtn.type = "button";
        signOutBtn.title = "Sign out of Noviz AI. Your QuickBooks companies stay connected.";
        signOutBtn.onclick = function () { call("logout", {}).then(function () { window.location.href = "./?signed_out=1"; }, showError); };
        actions.appendChild(newBtn);
        actions.appendChild(companiesBtn);
        actions.appendChild(settingsBtn);
        actions.appendChild(supportBtn);
        actions.appendChild(helpLink);
        actions.appendChild(signOutBtn);
        header.appendChild(actions);

        addDialog = buildAddDialog();
        settingsPanel = buildSettings();
        companiesView = buildCompaniesView();
        list = el("div", "nz-list");
        list.addEventListener("click", onListClick);

        composer = el("div", "nz-composer");
        input = el("textarea", "nz-input");
        input.rows = 1;
        // One line to start; grows with the text up to the CSS max-height.
        function fitInput() { input.style.height = "auto"; input.style.height = input.scrollHeight + "px"; }
        input.addEventListener("input", fitInput);
        input.placeholder = "Ask about your QuickBooks data…";
        input.addEventListener("keydown", function (e) {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input.value); }
        });
        sendBtn = el("button", "nz-send", "↑");
        sendBtn.type = "button";
        sendBtn.title = "Send";
        sendBtn.setAttribute("aria-label", "Send");
        sendBtn.onclick = function () { send(input.value); };
        fileInput = el("input", "nz-file-input");
        fileInput.type = "file";
        fileInput.accept = "image/jpeg,image/png,image/webp,application/pdf";
        fileInput.hidden = true;
        fileInput.onchange = function () {
            var file = fileInput.files && fileInput.files[0];
            fileInput.value = "";
            sendFile(file);
        };
        // The ＋ menu (ChatGPT style): Attach and Scan, then the items the relay
        // says this company's ERP supports (Approvals, Mail, ...). One button
        // keeps the text box wide on a phone.
        menu = el("div", "nz-menu");
        menu.hidden = true;
        menu.setAttribute("role", "menu");
        function menuItem(icon, label, onChoose) {
            var item = el("button", "nz-menu-item");
            item.type = "button";
            item.setAttribute("role", "menuitem");
            item.appendChild(el("span", "nz-menu-icon", icon));
            item.appendChild(el("span", "", label));
            item.onclick = function () { closeMenu(); if (!busy) onChoose(); };
            return item;
        }
        attachBtn = menuItem("📎", "Attach a document", function () { fileInput.click(); });
        // Camera (📷): on a phone or tablet the camera opens to photograph the document.
        cameraInput = el("input", "nz-file-input");
        cameraInput.type = "file";
        cameraInput.accept = "image/*";
        cameraInput.setAttribute("capture", "environment");
        cameraInput.hidden = true;
        cameraInput.onchange = function () {
            var file = cameraInput.files && cameraInput.files[0];
            cameraInput.value = "";
            sendFile(file);
        };
        cameraBtn = menuItem("📷", "Scan with camera", function () { cameraInput.click(); });
        menu.appendChild(attachBtn);
        menu.appendChild(cameraBtn);
        var MENU_ICONS = { approvals: "⏳", mail: "✉️", notifications: "🔔" };
        call("chat_menu").then(function (data) {
            (data.items || []).forEach(function (it) {
                // An item this ERP cannot answer shows its empty answer ("No emails.").
                menu.appendChild(menuItem(MENU_ICONS[it.id] || "•", it.label, function () {
                    if (it.prompt) return send(it.prompt);
                    addBubble("nz-user", escapeHtml(it.label));
                    addBubble("nz-agent", renderMarkdown(it.empty || ""));
                }));
            });
        }, function () {});
        plusBtn = el("button", "nz-plus", "+");
        plusBtn.type = "button";
        plusBtn.title = "More";
        plusBtn.setAttribute("aria-label", "More");
        plusBtn.setAttribute("aria-haspopup", "menu");
        plusBtn.setAttribute("aria-expanded", "false");
        plusBtn.onclick = function () { if (menu.hidden) openMenu(); else closeMenu(); };
        function openMenu() { if (busy) return; menu.hidden = false; plusBtn.setAttribute("aria-expanded", "true"); }
        function closeMenu() { menu.hidden = true; plusBtn.setAttribute("aria-expanded", "false"); }
        document.addEventListener("click", function (e) { if (!menu.hidden && !composer.contains(e.target)) closeMenu(); });
        document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeMenu(); });
        composer.appendChild(menu);
        composer.appendChild(plusBtn);
        composer.appendChild(fileInput);
        composer.appendChild(cameraInput);
        composer.appendChild(input);
        composer.appendChild(sendBtn);

        root.appendChild(header);
        root.appendChild(settingsPanel);
        root.appendChild(companiesView);
        root.appendChild(supportView.element);
        root.appendChild(list);
        root.appendChild(composer);
        root.appendChild(addDialog);
        container.appendChild(root);

        var justDisconnected = /[?&]disconnected=1/.test(window.location.search);
        // An unverified Intuit email (Add company with an unverified Intuit account): the same message as the sign-in page.
        var unverifiedEmail = /[?&]error=unverified/.test(window.location.search);

        // The app's QuickBooks App Store categories (server setting QB_APP_CATEGORIES): " in these areas: a, b and c".
        function areasText(categories) {
            var list = (categories || []).map(function (c) { return String(c).toLowerCase(); });
            if (!list.length) return "";
            var joined = list.length === 1 ? list[0] : list.slice(0, -1).join(", ") + (list.length > 2 ? "," : "") + " and " + list[list.length - 1];
            return " in these areas: " + joined;
        }

        function welcome() {
            if (!status) return;
            if (!status.connected) {
                // No company open: the companies list (Connect to QuickBooks, or Add company) opens above the chat.
                var text = justDisconnected
                    ? "Noviz AI is disconnected from your QuickBooks company. Your QuickBooks data has not been changed. You can connect again at any time."
                    : (status.companies || []).length
                        ? "Open one of your QuickBooks companies, or add another company."
                        : "Welcome " + status.user_name + ". Connect your QuickBooks Online company to start.";
                addBubble("nz-agent", renderMarkdown(text));
                showCompanies(true);
                return;
            }
            if (status.configured) {
                var trial = status.trial_ends_at ? " Your free trial runs until **" + formatDateTime(status.trial_ends_at) + "**." : "";
                addBubble("nz-agent", renderMarkdown(
                    "Hello " + status.user_name + ". Noviz AI works with your QuickBooks data for " + (status.company_name || "your company") +
                    areasText(status.categories) + "." + trial + " What would you like to do?"
                ));
            } else {
                addBubble("nz-agent", renderMarkdown(
                    "QuickBooks is connected. You are not subscribed to Noviz AI. Subscribe at noviz.in to receive your Noviz AI key, then enter it under **Settings**."
                ));
                settingsPanel.hidden = false;
            }
        }

        function loadStatus(greet) {
            call("status").then(function (s) {
                status = s;
                var trial = s.trial_ends_at ? " · Free trial until " + formatDateTime(s.trial_ends_at) : "";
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
                if (unverifiedEmail) {
                    unverifiedEmail = false;
                    history.replaceState(null, "", window.location.pathname);
                    addBubble("nz-agent nz-error", "Your Intuit email address is not verified yet. Verify it on the " +
                        '<a href="https://accounts.intuit.com/app/account-manager/security" target="_blank" rel="noopener">Intuit Sign in &amp; security page</a>, then sign in again.');
                }
                justDisconnected = false;
            }, function (err) {
                if (err.reconnect) { window.location.href = "./"; return; }
                showError(err);
            });
        }

        loadStatus(true);
        input.focus();
        // Back on this tab (for example after disconnecting in QuickBooks): the companies are confirmed again.
        document.addEventListener("visibilitychange", function () {
            if (document.visibilityState === "visible" && status) loadStatus(false);
        });
    }

    document.addEventListener("DOMContentLoaded", function () {
        createChat(document.getElementById("nz-chat"));
    });
})();
