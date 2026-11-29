(() => {
    "use strict";

    const host = window.PluginHost;
    const mark = "yp-mention-avatar";
    const selector = "button.mention";
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

    let active = null;

    function idOf(value) {
        return typeof value === "string" && uuid.test(value)
            ? value.toLowerCase()
            : null;
    }

    function norm(value) {
        return String(value || "").trim().replace(/^@/, "").normalize("NFC").toLowerCase();
    }

    function fiber(el) {
        const key = Object.keys(el).find(k => k.startsWith("__reactFiber$"));
        return key ? el[key] : null;
    }

    function isRole(el) {
        return el.matches('.role-mention,[data-role-id],[data-mention-type="role"]');
    }

    function directId(el) {
        if (isRole(el)) return null;

        const id = idOf(el.dataset.userId || el.dataset.mentionId);
        if (id) return id;

        let f = fiber(el);

        for (let i = 0; f && i < 4; i++, f = f.return) {
            if (i && f.stateNode instanceof Element) break;

            const p = f.memoizedProps || {};

            if (p.message || p.roleId || p.role || p.mentionType === "role") break;

            const component = String(f.type?.displayName || f.type?.name || "");

            const user = idOf(
                p.mentionedUserId ||
                p.mentionUserId ||
                p.mention?.userId ||
                (i === 0 || /mention/i.test(component) ? p.userId || p.user?.id : null)
            );

            if (user) return user;
        }

        return null;
    }

    function rawMessage(row, state) {
        const id = row.dataset.messageId;
        if (!id) return null;

        function content(m) {
            return m && String(m.id ?? m.message_id) === id && typeof m.content === "string"
                ? m.content
                : null;
        }

        let f = fiber(row);

        for (let i = 0; f && i < 12; i++, f = f.return) {
            const p = f.memoizedProps || {};

            for (const m of [p.message, p.msg, p.item, p.m, p]) {
                const text = content(m);
                if (text !== null) return text;
            }
        }

        for (const index of [state?.messagesById, state?.messages, state?.messagesByChannel]) {
            if (!index || typeof index !== "object") continue;

            const text = content(index instanceof Map ? index.get(id) : index[id]);
            if (text !== null) return text;

            const groups = index instanceof Map ? [...index.values()] : Object.values(index);

            for (const group of groups) {
                const exact = content(group);
                if (exact !== null) return exact;

                if (Array.isArray(group)) {
                    const match = group.find(m => String(m?.id ?? m?.message_id) === id);
                    const text = content(match);
                    if (text !== null) return text;
                } else {
                    const text = content(group instanceof Map ? group.get(id) : group?.[id]);
                    if (text !== null) return text;
                }
            }
        }

        return null;
    }

    function rowIds(row, state) {
        const buttons = [...row.querySelectorAll(selector)].filter(
            b => b.closest(".msg[data-message-id]") === row
        );

        const raw = rawMessage(row, state);
        const ids = new Map();

        if (
            typeof raw !== "string" ||
            /[`\\]/.test(raw) ||
            /<@&|^\s*>/m.test(raw) ||
            buttons.some(b => b.closest('[class*="reply"],[class*="quote"]'))
        ) return ids;

        const tokens = [...raw.matchAll(/<@(!?)([0-9a-f-]{36})>/gi)].map(m => idOf(m[2]));

        if (tokens.length !== buttons.length || tokens.some(id => !id)) return ids;

        if (buttons.some((b, i) => {
            const direct = directId(b);

            if (direct && direct !== tokens[i]) return true;
            if (isRole(b)) return true;

            const profile = state?.profiles?.[tokens[i]];
            const name = norm(b.textContent);

            return name === "everyone" || name === "here" || (
                profile && ![profile.username, profile.display_name].some(n => norm(n) === name)
            );
        })) return ids;

        buttons.forEach((b, i) => ids.set(b, tokens[i]));

        return ids;
    }

    function avatarURL(s, profile) {
        if (!profile?.avatar_path || !s.media) return null;

        try {
            const url = new URL(
                s.media.publicUrl("avatars", profile.avatar_path),
                location.origin
            );

            if (
                url.protocol !== "https:" ||
                url.hostname !== "files.yapper.website" ||
                url.username ||
                url.password
            ) return null;

            return url.href;
        } catch {
            return null;
        }
    }

    function schedule(s) {
        if (active !== s || s.frame) return;

        s.frame = requestAnimationFrame(() => {
            s.frame = 0;
            scan(s);
        });
    }

    function lookup(s, id) {
        if (s.cache.has(id) || s.pending.has(id) || !s.lookup) return;

        s.pending.add(id);
        s.queue.push(id);
        drain(s);
    }

    function drain(s) {
        while (active === s && s.inflight < 2 && s.queue.length) {
            const id = s.queue.shift();
            s.inflight++;

            Promise.resolve()
                .then(() => active === s ? s.lookup.getProfile(id) : null)
                .then(profile => {
                    if (active !== s) return;
                    s.cache.set(id, profile && idOf(profile.id) === id ? profile : null);
                })
                .catch(() => {
                    if (active === s) s.cache.set(id, null);
                })
                .finally(() => {
                    s.inflight--;
                    s.pending.delete(id);
                    schedule(s);
                    drain(s);
                });
        }
    }

    function decorate(mention, url) {
        const old = mention.querySelector(":scope > ." + mark);

        if (!url) {
            old?.remove();
            return;
        }

        if (old?.getAttribute("src") === url) return;

        old?.remove();

        const img = document.createElement("img");

        img.className = mark;
        img.alt = "";
        img.draggable = false;
        img.referrerPolicy = "no-referrer";
        img.setAttribute("aria-hidden", "true");
        img.onerror = () => img.hidden = true;
        img.src = url;

        mention.prepend(img);
    }

    function scan(s) {
        if (active !== s) return;

        const state = s.store?.getState();
        const rows = new Map();

        for (const mention of document.querySelectorAll(selector)) {
            const row = mention.closest(".msg[data-message-id]");

            if (!row || mention.closest('[contenteditable="true"]')) continue;

            if (!rows.has(row)) rows.set(row, rowIds(row, state));

            const direct = directId(mention);
            const id = direct || rows.get(row).get(mention);

            if (!id) {
                decorate(mention, null);
                continue;
            }

            const profile = state?.profiles?.[id] || s.cache.get(id);

            if (!profile) lookup(s, id);

            const valid = direct || (
                profile && [profile.username, profile.display_name].some(
                    n => norm(n) === norm(mention.textContent)
                )
            );

            decorate(mention, valid ? avatarURL(s, profile) : null);
        }
    }

    async function connect(s) {
        if (active !== s || s.connecting || (s.store && s.media)) return;
        if (!window.yaplay?.getRuntime) return;

        s.connecting = true;

        try {
            const runtime = await window.yaplay.getRuntime();

            if (active !== s) return;

            s.store = window.yaplay.findStore(runtime);

            s.media = [...runtime.c.values()]
                .map(m => m.exports)
                .find(m => typeof m?.publicUrl === "function");

            if (s.store && !s.unsubscribe) {
                s.unsubscribe = s.store.useStore.subscribe(() => schedule(s));
            }

            schedule(s);
        } catch {
        } finally {
            s.connecting = false;
        }
    }

    host.register({
        id: "mentionavatars",
        name: "MentionAvatars",
        description: "Shows user avatars inside mentions. Made by @Yuta",

        start() {
            if (active) return;

            const s = active = {
                cache: new Map(),
                pending: new Set(),
                queue: [],
                inflight: 0,
                frame: 0
            };

            document.querySelectorAll("." + mark).forEach(el => el.remove());

            s.style = document.createElement("style");
            s.style.textContent = `
                img.${mark} {
                    display: inline-block !important;
                    width: 16px !important;
                    height: 16px !important;
                    min-width: 16px !important;
                    border-radius: 50% !important;
                    object-fit: cover !important;
                    vertical-align: -3px;
                    margin-inline-end: 4px;
                    pointer-events: none;
                    flex-shrink: 0;
                }

                img.${mark}[hidden] {
                    display: none !important;
                }
            `;

            document.head.appendChild(s.style);

            s.observer = new MutationObserver(() => schedule(s));

            s.observer.observe(document.body, {
                childList: true,
                subtree: true,
                characterData: true
            });

            function tick() {
                s.lookup = host.all().find(p =>
                    p.id === "permissionsviewer" && typeof p.getProfile === "function"
                );

                connect(s);
                schedule(s);
            }

            s.timer = setInterval(tick, 5000);
            tick();
        },

        stop() {
            const s = active;
            active = null;

            if (!s) return;

            s.observer?.disconnect();
            s.unsubscribe?.();

            clearInterval(s.timer);
            cancelAnimationFrame(s.frame);

            s.style?.remove();
            s.queue.length = 0;
            s.cache.clear();

            document.querySelectorAll("." + mark).forEach(el => el.remove());
        }
    });
})();
