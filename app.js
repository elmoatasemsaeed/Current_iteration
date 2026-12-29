/**
 * Configuration & Global State
 */
const CONFIG = {
    REPO_NAME: "elmoatasemsaeed/Current_iteration",
    FILE_PATH: "db.json",
    ARCHIVE_PATH: "delivery_archive.json",
    WORKING_HOURS: 5,
    START_HOUR: 9,
    END_HOUR: 17,
    WEEKEND: [5, 6], // الجمعة والسبت
    BACKLOG_MONTHS: 2,
    IGNORED_PR_REPOS: ["AutomatedTesting", "Performance Testing", "Outreach"]
};
const AZURE_CONFIG = {
    ORG: "NTDotNet",
    PROJECT: "LDM",
    QUERY_ID: "8a732680-07a6-4dff-bdbd-7800644f61b9",
    BACKLOG_QUERY_ID: "8e60a3dd-d754-44d2-95ec-993c4e0d135b",
    TIMEOUT: 120000
};

/**
 * Escapes HTML special characters to prevent XSS attacks.
 */
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    const div = document.createElement('div');
    div.textContent = str.toString();
    return div.innerHTML;
}

let db = {
    users: [],
    vacations: [],
    holidays: [],
    deliveryLogs: [],
    deliveryPresets: [],
    deliveryContacts: {},
    currentStories: [],
    customTags: [],
    backlogStories: [],
    areaComments: [],
    standupCommentsStore: {},
    pullRequests: [],
    workItemsMap: {},
    workItemHistory: {},
    lastSuccessfulSync: null
};

let currentData = [];
let currentUser = null;

function isBacklogStory(story) {
    return story && story.isBacklog === true;
}
function isRegularStory(story) {
    return story && (story.type === 'User Story' || story.type === 'CR');
}

/**
 * Returns true if a repository name is in CONFIG.IGNORED_PR_REPOS (case-insensitive).
 */
function isIgnoredPRRepo(repoName) {
    if (!repoName) return false;
    const normalized = repoName.toString().trim().toLowerCase();
    return (CONFIG.IGNORED_PR_REPOS || []).some(r => r.toLowerCase() === normalized);
}

/**
 * Returns true if a PR belongs to an ignored repository (supports raw Azure PRs and stored PR objects).
 */
function isIgnoredPR(pr) {
    if (!pr) return true;
    const repoName = typeof pr.repository === 'string'
        ? pr.repository
        : pr.repository?.name;
    return isIgnoredPRRepo(repoName);
}

/**
 * Strips PRs belonging to ignored repositories from db.pullRequests and story.pullRequests.
 */
function filterIgnoredPRsFromDb() {
    if (Array.isArray(db.pullRequests)) {
        db.pullRequests = db.pullRequests.filter(pr => !isIgnoredPR(pr));
    }
    const stripStoryPRs = (stories) => {
        if (!Array.isArray(stories)) return;
        stories.forEach(s => {
            if (Array.isArray(s?.pullRequests)) {
                s.pullRequests = s.pullRequests.filter(pr => !isIgnoredPR(pr));
            }
        });
    };
    stripStoryPRs(db.currentStories);
    stripStoryPRs(db.backlogStories);
}

/**
 * Splits MobileApp stories into "App Link" or keeps them as "MobileApp"
 * based on the Azure DevOps [NT.Backlog.Item.Type] field.
 */
function applyMobileAppTeamSplit(area, backlogItemType) {
    if (!area) return area;
    const normalizedArea = String(area).replace(/\s+/g, '').toLowerCase();
    if (normalizedArea !== 'mobileapp') return area;

    const normalizedType = String(backlogItemType || '').replace(/\s+/g, '').toLowerCase();
    return normalizedType === 'applink' ? 'App Link' : area;
}

/**
 * Resolves the normalized Business Area for a story row, falling back to
 * Iteration Path and applying team-specific rules (Integration, MobileApp split).
 */
function resolveStoryArea(rawArea, iterationPath, backlogItemType) {
    let area = String(rawArea || '').trim();
    if (area.toLowerCase() === 'integration') area = 'LDM Integration';
    if (!area) {
        const path = String(iterationPath || '').trim();
        area = path.includes('\\') ? path.split('\\')[0].trim() : path;
    }
    area = applyMobileAppTeamSplit(area, backlogItemType);
    return area || 'General';
}

// =================================================================
// STANDUP COMMENTS HELPERS
// =================================================================

function getStandupComments(storyId) {
    if (db.standupCommentsStore && db.standupCommentsStore[storyId]) {
        return db.standupCommentsStore[storyId];
    }
    return [];
}

function migrateStandupComments() {
    if (!db.standupCommentsStore) db.standupCommentsStore = {};
    let migrated = false;

    const migrateStories = (stories) => {
        (stories || []).forEach(story => {
            if (story.standupComments && story.standupComments.length > 0) {
                if (!db.standupCommentsStore[story.id]) {
                    db.standupCommentsStore[story.id] = [];
                }
                db.standupCommentsStore[story.id] = story.standupComments;
                delete story.standupComments;
                migrated = true;
            }
        });
    };

    migrateStories(db.currentStories);
    migrateStories(db.backlogStories);

    if (migrated) {
        console.log('✅ Standup comments migrated to central store.');
    }
}

function pruneStandupComments() {
    if (!db.standupCommentsStore) return;

    const activeIds = new Set();
    (db.currentStories || []).forEach(s => activeIds.add(s.id.toString()));
    (db.backlogStories || []).forEach(s => activeIds.add(s.id.toString()));

    let prunedCount = 0;
    Object.keys(db.standupCommentsStore).forEach(id => {
        if (!activeIds.has(id.toString())) {
            delete db.standupCommentsStore[id];
            prunedCount++;
        }
    });

    if (prunedCount > 0) {
        console.log(`🧹 Pruned ${prunedCount} orphaned standup comment entries.`);
    }
}

// =================================================================
// HELPER FUNCTIONS (UPDATED WITH NEW CLASSES)
// =================================================================

function renderTagDropdown(storyId, selectedTags = []) {
    const customTagsList = db.customTags || [];
    if (customTagsList.length === 0) return '';
    return `
        <div class="relative inline-block group">
            <button class="w-6 h-6 flex items-center justify-center rounded-full bg-gray-50 border border-gray-200 text-gray-400 hover:bg-indigo-50 hover:text-indigo-600 transition-all pb-0.5">
                <span class="text-sm font-bold">+</span>
            </button>
            <div class="hidden group-hover:block absolute left-0 top-full mt-0 pt-2 w-48 z-[999]">
                <div class="bg-white border border-gray-100 shadow-2xl rounded-lg py-1 overflow-hidden">
                    <div class="px-3 py-1.5 text-[9px] font-bold text-gray-400 border-b border-gray-50 bg-gray-50/50">Select Tag</div>
                    <div class="max-h-40 overflow-y-auto">
                        ${customTagsList.map(tag => {
                            const isPicked = selectedTags.includes(tag);
                            return `
                                <button onclick="tagManager.toggleTagInStory('${storyId}', '${encodeURIComponent(tag)}')" 
                                        class="w-full text-left px-3 py-2 text-[11px] font-medium ${isPicked ? 'bg-purple-50 text-purple-700' : 'text-slate-600 hover:bg-indigo-50 hover:text-indigo-600'} transition-colors flex items-center justify-between">
                                    ${escapeHtml(tag)}
                                    ${isPicked ? '<span class="text-purple-600 font-bold">✓</span>' : ''}
                                </button>
                            `;
                        }).join('')}
                    </div>
                </div>
            </div>
        </div>
    `;
}

function renderComments(story) {
    const comments = getStandupComments(story.id);
    if (!comments.length) return '';
    return `
        <div class="space-y-2 max-h-28 overflow-y-auto pr-1">
            ${comments.slice().reverse().map(c => `
                <div class="bg-white p-2 rounded-lg border border-indigo-100/50 shadow-sm">
                    <div class="flex justify-between items-center mb-1">
                        <span class="text-[9px] font-bold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">${escapeHtml(c.date)}</span>
                    </div>
                    <p class="text-[11px] text-slate-600 leading-tight italic">"${escapeHtml(c.text)}"</p>
                </div>
            `).join('')}
        </div>
    `;
}

/**
 * حساب عدد الأيام الفعلية منذ تفعيل القصة (Active) اعتماداً على بيانات Azure
 */
function getStoryActiveDays(story) {
    if (!story) return { days: 0, startDate: null, colorClass: 'bg-google-green' };

    let startDate = null;

    // 1) الأولوية لتاريخ تفعيل الـ User Story نفسها من Azure (Microsoft.VSTS.Common.ActivatedDate)
    if (story.activatedDate) {
        const d = new Date(story.activatedDate);
        if (!isNaN(d.getTime())) startDate = d;
    }

    // 2) حل ثانوي: أول انتقال لحالة Active من سجل Azure (workItemHistory)
    if (!startDate && db.workItemHistory && db.workItemHistory[story.id]) {
        const activeEntry = db.workItemHistory[story.id].find(h => (h.newState || '').toLowerCase() === 'active' && h.date);
        if (activeEntry) {
            const d = new Date(activeEntry.date);
            if (!isNaN(d.getTime())) startDate = d;
        }
    }

    // 3) حل أخير: أقدم Activated Date من تاسكات القصة
    if (!startDate && Array.isArray(story.tasks) && story.tasks.length > 0) {
        const taskDates = story.tasks
            .map(t => t['Activated Date'])
            .filter(Boolean)
            .map(d => new Date(d))
            .filter(d => !isNaN(d.getTime()))
            .sort((a, b) => a - b);
        if (taskDates.length > 0) startDate = taskDates[0];
    }

    if (!startDate) return { days: 0, startDate: null, colorClass: 'bg-google-green' };

    const endRef = (story.state === 'Closed' && story.changedDate) ? new Date(story.changedDate) : new Date();
    const startMidnight = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    const endMidnight = new Date(endRef.getFullYear(), endRef.getMonth(), endRef.getDate());
    const diffDays = Math.floor((endMidnight - startMidnight) / (1000 * 60 * 60 * 24)) + 1;
    const days = Math.max(1, diffDays);

    let colorClass = 'bg-google-green';
    if (days >= 7 && days <= 12) colorClass = 'bg-google-yellow';
    else if (days > 12) colorClass = 'bg-google-red shadow-google-red/20 animate-pulse';

    return { days, startDate, colorClass };
}

/**
 * Unified story card generator (Updated with new classes)
 */
function createStoryCard(story, options = {}) {
    const {
        mode = 'regular',
        showTagDropdown = true,
        showCommentsButton = true,
        customClass = '',
        showStatus = true,
    } = options;

    const isBacklog = mode === 'backlog';
    const isSupport = mode === 'support';

    const tags = [...new Set([...(story.tags || []), ...(story.customTags || [])])];
    const commentsCount = getStandupComments(story.id).length;
    const releaseDate = story.expectedRelease ? (story.expectedRelease instanceof Date ? story.expectedRelease.toLocaleDateString('en-GB') : new Date(story.expectedRelease).toLocaleDateString('en-GB')) : null;

    // ----- التحقق من صحة Iteration Path -----
    const iterationPathValid = !!(story.iterationPath && /[\d\/]/.test(story.iterationPath));
    const iterationPathIndicator = (!isBacklog && !isSupport)
        ? `<span class="text-[10px] font-bold ${iterationPathValid ? 'text-green-600' : 'text-red-600'} ml-1 inline-flex items-center gap-1 min-w-0 flex-1" title="${escapeHtml(story.iterationPath || 'N/A')}">
                ${iterationPathValid ? '✅' : '❌'}
                <span class="truncate">IP: ${escapeHtml(story.iterationPath || 'N/A')}</span>
           </span>`
        : '';

    let statusHtml = '';
    if (showStatus && !isBacklog) {
        const state = story.state || '';
        let statusClass = 'status-active';
        if (state === 'Tested') statusClass = 'status-tested';
        else if (state === 'Delayed') statusClass = 'status-delayed';
        else if (state === 'On-Hold') statusClass = 'status-onhold';
        else if (state === 'Closed') statusClass = 'status-closed';
        statusHtml = `<span class="status-badge ${statusClass}">${escapeHtml(state)}</span>`;
    }

    let tagDropdownHtml = showTagDropdown ? renderTagDropdown(story.id, story.customTags || []) : '';
    let commentsHtml = showCommentsButton && !isBacklog ?
        `<button onclick="ui.openCommentsModal('${story.id}')" class="btn btn-outline text-indigo-600 border-indigo-300 hover:bg-indigo-50 text-[11px] py-0.5 px-1.5 leading-tight">💬 <span class="font-bold">${commentsCount}</span></button>` : '';

    let extraFields = '';
    if (isBacklog) {
        extraFields = `
            <div class="grid grid-cols-2 gap-2 border-t pt-2 text-[11px]">
                <div><div class="text-gray-400 uppercase font-bold text-[9px]">Area</div><div class="text-slate-700 truncate">${escapeHtml(story.area)}</div></div>
                <div><div class="text-gray-400 uppercase font-bold text-[9px]">Priority</div><div class="text-slate-700 font-bold">P${escapeHtml(story.priority)}</div></div>
            </div>
        `;
    } else if (isSupport) {
        extraFields = `
            <div class="grid grid-cols-2 gap-2 border-t pt-2 text-[11px]">
                <div><div class="text-gray-400 uppercase font-bold text-[9px]">Assigned To</div><div class="text-slate-700 truncate font-medium">${escapeHtml(story.assignedTo)}</div></div>
                <div><div class="text-gray-400 uppercase font-bold text-[9px]">Priority</div><div class="text-slate-700 font-bold">P${escapeHtml(story.priority)}</div></div>
            </div>
            <div class="text-[10px] text-gray-400 mt-2 border-t border-gray-100 pt-1">Area: ${escapeHtml(story.area || "General")} | Updated: ${story.changedDate ? new Date(story.changedDate).toLocaleDateString('en-GB') : 'N/A'}</div>
        `;
    } else {
        // regular mode (Kanban) — يحتفظ بكل بيانات الكانبان الحالية + بيانات Active Workstreams المطلوبة (بدون الإجازات وبدون Target Delivery/Resolved)
        const now = new Date();
        const calc = story.calc || {};

        const devTasks = (story.tasks || []).filter(t => ["Development", "DB Modification"].includes(t['Activity']));
        const devEst = devTasks.reduce((acc, t) => acc + parseFloat(t['Original Estimation'] || 0), 0);
        const testEst = (story.tasks || []).filter(t => t['Activity'] === 'Testing').reduce((acc, t) => acc + parseFloat(t['Original Estimation'] || 0), 0);

        const nonTestTasks = (story.tasks || []).filter(t => t['Activity'] !== 'Testing' && t['Activity'] !== 'Preparation');
        const totalDevTasks = nonTestTasks.length;
        const completedDevTasks = nonTestTasks.filter(t => ['Closed', 'To Be Reviewed', 'Resolved'].includes(t['State'])).length;

        const devActivatedDates = devTasks.map(t => t['Activated Date']).filter(Boolean).sort();
        const devStartDisplay = devActivatedDates.length > 0 ? new Date(devActivatedDates[0]).toLocaleDateString('en-GB') : 'TBD';
        let devResolveDate = 'N/A';
        const resolvedDevTasks = devTasks.filter(t => ['Closed', 'Resolved', 'To Be Reviewed'].includes(t['State']) && t['Changed Date']);
        if (resolvedDevTasks.length > 0) {
            const latestTask = resolvedDevTasks.slice().sort((a, b) => new Date(b['Changed Date']) - new Date(a['Changed Date']))[0];
            devResolveDate = new Date(latestTask['Changed Date']).toLocaleDateString('en-GB');
        }

        const execTask = (story.tasks || []).find(t => t['Title'] && t['Title'].toLowerCase().includes('execution'));
        const testStartDisplay = (execTask && execTask['Activated Date']) ? new Date(execTask['Activated Date']).toLocaleDateString('en-GB') : 'Waiting';

        const isDevLate = calc.devEnd instanceof Date && now > calc.devEnd && (story.state !== 'Resolved' && story.state !== 'Tested' && story.state !== 'Closed');
        const devLightColor = (story.state === 'Resolved' || story.state === 'Tested' || story.state === 'Closed')
            ? 'bg-google-green shadow-[0_0_8px_rgba(34,197,94,0.6)]'
            : (isDevLate ? 'bg-google-red animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.6)]' : 'bg-gray-300');
        const isTestLate = calc.testEnd instanceof Date && now > calc.testEnd && (story.state !== 'Tested' && story.state !== 'Closed');
        const testLightColor = (story.state === 'Tested' || story.state === 'Closed')
            ? 'bg-google-green shadow-[0_0_8px_rgba(34,197,94,0.6)]'
            : (isTestLate ? 'bg-google-red animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.6)]' : 'bg-gray-300');

        const totalBugs = story.bugs ? story.bugs.length : 0;
        const completedBugs = story.bugs ? story.bugs.filter(b => ['Closed', 'Resolved', 'Cancel'].includes(b['State'])).length : 0;
        const devEstDisplay = Number(devEst.toFixed(2));
        const testEstDisplay = Number(testEst.toFixed(2));

        const testCases = story.testCases || [];
        const totalTC = testCases.length;
        const completedTC = testCases.filter(tc => ['Pass', 'Fail', 'Not Applicable'].includes(tc.state)).length;

        const totalEst = devEst + testEst;
        const bugEstimate = 0.15 * totalEst;
        const actualBugEffort = (story.bugs || [])
            .filter(b => ['Closed', 'Resolved', 'Cancel'].includes(b['State']))
            .reduce((acc, b) => acc + parseFloat(b['Original Estimation'] || 0), 0);
        let bugColor = 'text-gray-500';
        if (bugEstimate > 0) {
            if (actualBugEffort <= bugEstimate) bugColor = 'text-google-green';
            else bugColor = 'text-google-red';
        }

        extraFields = `
            <div class="grid grid-cols-2 gap-2 border-t pt-2">
                <div class="text-[11px]">
                    <div class="flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full ${devLightColor}"></span>
                        <span class="text-gray-400 uppercase font-bold text-[9px]">Dev</span>
                    </div>
                    <div class="text-slate-700 truncate font-medium mt-0.5">${escapeHtml(story.assignedTo)}</div>
                    <div class="flex justify-between items-center mt-1">
                        <span class="text-blue-500 font-bold">${devEstDisplay}h</span>
                        <span class="text-red-500 text-[10px] font-bold">🐞${completedBugs}/${totalBugs}</span>
                    </div>
                    <div class="text-[9px] text-gray-500 font-bold mt-1">Tasks: <span class="text-slate-700">${completedDevTasks}/${totalDevTasks}</span></div>
                    <div class="text-[9px] text-gray-500 mt-1">Start: <span class="font-medium">${escapeHtml(devStartDisplay)}</span></div>
                </div>
                <div class="text-[11px] border-l pl-2">
                    <div class="flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full ${testLightColor}"></span>
                        <span class="text-gray-400 uppercase font-bold text-[9px]">Tester</span>
                    </div>
                    <div class="text-slate-700 truncate font-medium mt-0.5">${escapeHtml(story.tester)}</div>
                    <div class="flex justify-between items-center mt-1">
                        <span class="text-green-500 font-bold">${testEstDisplay}h</span>
                        <span class="text-indigo-500 text-[10px] font-bold">📋${completedTC}/${totalTC}</span>
                    </div>
                    <div class="text-[9px] text-gray-500 mt-1">Start: <span class="font-medium">${escapeHtml(testStartDisplay)}</span></div>
                    <div class="text-[9px] text-google-green font-bold mt-1">Resolved: ${escapeHtml(devResolveDate)}</div>
                </div>
            </div>
            <div class="flex justify-between items-center mt-2 pt-2 border-t border-gray-200 text-[10px]">
                <span class="font-bold text-gray-500">🐞 Bug Estimate (15%):</span>
                <span class="font-mono">${bugEstimate.toFixed(1)}h</span>
                <span class="font-bold text-gray-500">Actual:</span>
                <span class="font-mono">${actualBugEffort.toFixed(1)}h</span>
                <span class="font-bold ${bugColor}">${bugEstimate > 0 ? ((actualBugEffort / bugEstimate) * 100).toFixed(0) : 0}%</span>
            </div>
        `;
    }

    const activeDays = (!isBacklog && !isSupport) ? getStoryActiveDays(story) : { days: 0, startDate: null, colorClass: '' };
    const showTopBar = (!isBacklog && !isSupport) || releaseDate || commentsHtml;
    const topBarHtml = showTopBar ? `
        <div class="flex items-center justify-between gap-1.5 mb-1.5">
            <div class="flex items-center gap-1">
                ${(!isBacklog && !isSupport) ? `<span class="px-1.5 py-0.5 rounded bg-gray-100 text-[10px] font-bold text-gray-600">P${escapeHtml(story.priority || 999)}</span>` : ''}
            </div>
            <div class="flex items-center gap-1.5 flex-wrap justify-end">
                ${activeDays.days > 0 ? `
                    <span title="Active since: ${activeDays.startDate ? activeDays.startDate.toLocaleDateString('en-GB') : 'N/A'}"
                          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black text-slate-800 shadow-sm ${activeDays.colorClass}">
                        ⏱ ${activeDays.days}d
                    </span>
                ` : ''}
                ${releaseDate ? `<span class="bg-purple-700 text-white text-[10px] font-bold px-2 py-0.5 rounded-md shadow-sm">📅 ${escapeHtml(releaseDate)}</span>` : ''}
                ${commentsHtml}
            </div>
        </div>
    ` : '';

    const tagsRowHtml = (tags.length > 0 || tagDropdownHtml) ? `
        <div class="flex flex-wrap items-center gap-1 mb-1.5">
            ${tags.map(tag => `<span class="px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-tighter ${(story.customTags || []).includes(tag) ? 'bg-purple-200 text-purple-700 border border-purple-300' : 'bg-slate-100 text-slate-500 border border-slate-200'}">${escapeHtml(tag.trim())}</span>`).join('')}
            ${tagDropdownHtml}
        </div>
    ` : '';

    const borderClass = isBacklog ? 'border-purple-200' : (isSupport ? 'border-gray-200' : 'border-gray-100');
    return `
        <div class="card relative p-3 ${borderClass} hover:border-google-blue ${customClass}">
            ${topBarHtml}
            ${tagsRowHtml}
            <div onclick="ui.openStoryModal('${story.id}')" class="text-[10px] font-bold text-google-blue cursor-pointer hover:underline flex items-center gap-1 min-w-0 mb-1.5">
                #${story.id}
                ${iterationPathIndicator}
            </div>
            <div onclick="ui.openStoryModal('${story.id}')" class="text-sm font-semibold text-slate-800 mb-2 line-clamp-2 cursor-pointer hover:text-google-blue transition">${escapeHtml(story.title)}</div>
            ${extraFields}
        </div>
    `;
}
// =================================================================
// ARCHIVER
// =================================================================
const archiver = {
    async runArchive() {
        const TenDaysAgo = Date.now() - (17 * 24 * 60 * 60 * 1000);
        const logsToArchive = db.deliveryLogs.filter(log => log.timestamp < TenDaysAgo);
        const logsToKeep = db.deliveryLogs.filter(log => log.timestamp >= TenDaysAgo);
        if (logsToArchive.length === 0) {
            return;
        }
        try {
            let archiveData = [];
            try {
                const response = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.ARCHIVE_PATH}`, {
                    headers: { 'Authorization': `token ${localStorage.getItem('gh_token')}` }
                });
                if (response.ok) {
                    const file = await response.json();
                    archiveData = JSON.parse(decodeURIComponent(escape(atob(file.content))));
                }
            } catch (e) { console.log("Archive file not found, creating new one."); }
            archiveData = [...archiveData, ...logsToArchive];
            await this.saveFileToGitHub(CONFIG.ARCHIVE_PATH, archiveData);
            db.deliveryLogs = logsToKeep;
            await dataProcessor.saveToGitHub();
            console.log(`${logsToArchive.length} records moved to archive.`);
        } catch (error) {
            console.error("Archive process failed:", error);
        }
    },
    async saveFileToGitHub(path, data) {
        const token = localStorage.getItem('gh_token');
        const url = `https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${path}`;
        let sha = "";
        const res = await fetch(url, { headers: { 'Authorization': `token ${token}` } });
        if (res.ok) {
            const file = await res.json();
            sha = file.sha;
        }
        const content = btoa(unescape(encodeURIComponent(JSON.stringify(data, null, 2))));
        await fetch(url, {
            method: 'PUT',
            headers: { 'Authorization': `token ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message: `Archive auto-update: ${new Date().toLocaleDateString()}`,
                content: content,
                sha: sha
            })
        });
    }
};

// =================================================================
// AUTH
// =================================================================
const auth = {
    async handleLogin() {
        const u = document.getElementById('username').value;
        const p = document.getElementById('password').value;
        const t = document.getElementById('gh-token').value;
        const azPat = document.getElementById('az-pat').value;
        const rem = document.getElementById('remember-me').checked;
        if (!u || !p || !t || !azPat) return alert("برجاء ملء جميع البيانات بما في ذلك Azure PAT");
        sessionStorage.setItem('az_pat', azPat);
        const loginBtn = document.querySelector("button[onclick='auth.handleLogin()']");
        const originalText = loginBtn.innerText;
        loginBtn.innerText = "جاري التحقق...";
        loginBtn.disabled = true;
        try {
            const response = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.FILE_PATH}`, {
                headers: {
                    'Authorization': `token ${t}`,
                    'Accept': 'application/vnd.github.v3.raw'
                }
            });
            if (response.ok) {
                const remoteDb = await response.json();
                const metaRes = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.FILE_PATH}`, {
                    headers: { 'Authorization': `token ${t}` }
                });
                const metaData = await metaRes.json();
                const userMatch = remoteDb.users.find(user => user.username === u && user.password === p);
                if (userMatch) {
                    db = remoteDb;
                    db.sha = metaData.sha;
                    if (!db.customTags) db.customTags = [];
                    if (!Array.isArray(db.deliveryPresets)) db.deliveryPresets = [];
                    if (!db.deliveryContacts || typeof db.deliveryContacts !== 'object' || Array.isArray(db.deliveryContacts)) db.deliveryContacts = {};
                    if (!db.backlogStories) db.backlogStories = [];
                    if (!db.areaComments) db.areaComments = [];
                    if (!db.standupCommentsStore) db.standupCommentsStore = {};
                    if (!db.pullRequests) db.pullRequests = [];
                    if (!db.workItemsMap) db.workItemsMap = {};
                    if (!db.workItemHistory) db.workItemHistory = {};
                    filterIgnoredPRsFromDb();
                    
                    migrateStandupComments();
                    
                    sessionStorage.setItem('gh_token', t);
                    sessionStorage.setItem('az_pat', azPat);
                    if (rem) localStorage.setItem('saved_creds', JSON.stringify({ u, p, t, azPat }));
                    currentUser = userMatch;
                    archiver.runArchive();
                    this.startApp();
                } else {
                    alert("خطأ في اسم المستخدم أو كلمة المرور داخل ملف GitHub");
                }
            } else {
                alert("تعذر الوصول للملف. تأكد من Token ومن اسم المستودع (Repo Name)");
            }
        } catch (e) {
            console.error(e);
            alert("حدث خطأ في الاتصال بـ GitHub. تأكد من الإنترنت والـ Token");
        } finally {
            loginBtn.innerText = originalText;
            loginBtn.disabled = false;
        }
    },
    startApp() {
        document.getElementById('login-screen').classList.add('hidden');
        document.getElementById('app-container').classList.remove('hidden');
        if (currentUser.role === 'viewer') {
            const uploadBtn = document.querySelector("button[onclick*='csv-input']");
            if (uploadBtn) uploadBtn.style.display = 'none';
            const settingsNav = document.querySelector("button[onclick*='settings']");
            if (settingsNav) settingsNav.style.display = 'none';
        }
        ui.switchTab('dashboard');
        dataProcessor.sync();
    },
    logout() {
        localStorage.removeItem('saved_creds');
        location.reload();
    }
};

// =================================================================
// DATA PROCESSOR
// =================================================================
const dataProcessor = {
    _savePromise: null,
    async saveToGitHub() {
        if (this._savePromise) return this._savePromise;
        this._savePromise = this._saveToGitHubInternal().finally(() => { this._savePromise = null; });
        return this._savePromise;
    },
    async _saveToGitHubInternal(forceFetchSha = false) {
    const token = sessionStorage.getItem('gh_token');
    if (!token) throw new Error('GitHub token missing');

    // ✅ Guard: رفض الحفظ لو كل الجداول الأساسية فاضية (حماية من المسح)
    const hasContent =
        (db.currentStories?.length || 0) +
        (db.backlogStories?.length || 0) +
        (db.users?.length || 0) > 0;

    if (!hasContent) {
        throw new Error('رفض الحفظ: قاعدة البيانات فاضية تماماً (حماية من المسح).');
    }

    let latestSha = db.sha;
    if (!latestSha || forceFetchSha) {
        const timestamp = Date.now();
        const metaRes = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.FILE_PATH}?t=${timestamp}`, {
            headers: { 'Authorization': `token ${token}` }
        });

        if (!metaRes.ok) {
            if (metaRes.status === 404) {
                throw new Error('الملف غير موجود على GitHub. لا يمكن الحفظ بدون SHA.');
            }
            throw new Error(`Failed to get metadata: ${metaRes.status} ${metaRes.statusText}`);
        }

        const metaData = await metaRes.json();
        latestSha = metaData.sha;
    }

    const dataToSave = { ...db };
    delete dataToSave.sha;
    const jsonString = JSON.stringify(dataToSave);
    const content = btoa(unescape(encodeURIComponent(jsonString)));

    const response = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.FILE_PATH}`, {
        method: 'PUT',
        headers: { 'Authorization': `token ${token}` },
        body: JSON.stringify({
            message: `Update db.json [${new Date().toLocaleString()}]`,
            content: content,
            sha: latestSha
        })
    });

    if (!response.ok) {
        const error = await response.json();
        if (response.status === 409 && !forceFetchSha) {
            console.warn('Conflict detected, retrying with fresh SHA...');
            return this._saveToGitHubInternal(true);
        }
        throw new Error(error.message || `Save failed: ${response.status}`);
    }

    const result = await response.json();
    db.sha = result.content.sha;
    console.log('Saved successfully with new SHA');
    return result;
},
    async sync() {
    const token = sessionStorage.getItem('gh_token');
    try {
        const response = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.FILE_PATH}`, {
            headers: {
                'Authorization': `token ${token}`,
                'Accept': 'application/vnd.github.v3.raw'
            }
        });

        if (response.ok) {
            db = await response.json();
            if (!db.customTags) db.customTags = [];
            if (!Array.isArray(db.deliveryPresets)) db.deliveryPresets = [];
            if (!db.deliveryContacts || typeof db.deliveryContacts !== 'object' || Array.isArray(db.deliveryContacts)) db.deliveryContacts = {};
            if (!db.backlogStories) db.backlogStories = [];
            if (!db.areaComments) db.areaComments = [];
            if (!db.standupCommentsStore) db.standupCommentsStore = {};
            if (!db.pullRequests) db.pullRequests = [];
            if (!db.workItemsMap) db.workItemsMap = {};
            if (!db.workItemHistory) db.workItemHistory = {};
            filterIgnoredPRsFromDb();

            const metaRes = await fetch(`https://api.github.com/repos/${CONFIG.REPO_NAME}/contents/${CONFIG.FILE_PATH}`, {
                headers: { 'Authorization': `token ${token}` }
            });
            const metaData = await metaRes.json();
            db.sha = metaData.sha;

            const convertDates = (story) => {
                if (story.expectedRelease) story.expectedRelease = new Date(story.expectedRelease);
                if (story.changedDate) story.changedDate = new Date(story.changedDate);
                return story;
            };
            if (db.currentStories && db.currentStories.length > 0) {
                db.currentStories = db.currentStories.map(convertDates);
                this.calculateTimelines(db.currentStories);
            }
            if (db.backlogStories && db.backlogStories.length > 0) {
                db.backlogStories = db.backlogStories.map(convertDates);
            }

            migrateStandupComments();
            pruneStandupComments();

            ui.renderAll();
        } else if (response.status === 404) {
            // ✅ فقط لو الملف مش موجود فعلاً
            console.log("File not found, creating new DB...");
            this.saveToGitHub();
        } else {
            // ✅ أي خطأ تاني (500, 408, 401, 403...) → منكملش ولا نكتب داتا
            throw new Error(`GitHub API returned ${response.status} ${response.statusText}`);
        }
    } catch (e) {
        console.error("Sync Error:", e);
        ui.showToast("خطأ في المزامنة مع GitHub: " + e.message, "error");
    }
},
    async handleCSV(event) {
        const file = event.target.files[0];
        ui.showLoader();
        try {
            const results = await new Promise((resolve, reject) => {
                Papa.parse(file, {
                    header: true,
                    skipEmptyLines: true,
                    complete: resolve,
                    error: reject
                });
            });
            await this.processRows(results.data);
            ui.showToast("تم تحديث البيانات بنجاح", "success");
        } catch (error) {
            console.error("CSV processing error:", error);
            ui.showToast("فشل معالجة الملف: " + error.message, "error");
        } finally {
            ui.hideLoader();
        }
    },
    async processRows(rows, { skipSave = false } = {}) {
    // ✅ Guard 1: منع التنفيذ لو الصفوف فاضية
    if (!Array.isArray(rows) || rows.length === 0) {
        console.warn('⚠️ processRows: لم يتم استلام أي صفوف. تم إلغاء العملية لحماية البيانات.');
        ui.showToast('⚠️ لم يتم استلام بيانات من Azure. تم إلغاء التحديث لحماية البيانات.', 'error');
        return;
    }

    const existingStoriesMap = new Map((db.currentStories || []).map(s => [String(s.id), s]));
    const newStories = [];
    let currentStory = null;
    rows.forEach(row => {
        const itemType = row['Work Item Type'];
        if (itemType === 'User Story' || itemType === 'CR' || itemType === 'Support log') {
            const backlogItemType = row['Backlog Item Type'] ?? row['NT.Backlog.Item.Type'] ?? "";
            const area = resolveStoryArea(row['Business Area'], row['Iteration Path'], backlogItemType);
            currentStory = {
                id: row['ID'],
                title: row['Title'],
                type: itemType,
                state: row['State'],
                assignedTo: row['Assigned To'] || "Unassigned",
                tester: row['Assigned To Tester'] || "Unassigned",
                area: area,
                backlogItemType: String(backlogItemType).trim(),
                priority: parseInt(row['Business Priority']) || 999,
                tags: row['Tags'] ? row['Tags'].split(';').filter(t => t.trim() !== "") : [],
                expectedRelease: row['Release Expected Date'] ? new Date(row['Release Expected Date']) : null,
                branch: row['Branch'] || "N/A",
                customer: row['Customer'] || "General",
                changedDate: row['Changed Date'] ? new Date(row['Changed Date']) : null,
                createdDate: row['Created Date'] ? new Date(row['Created Date']) : null,
                activatedDate: row['Activated Date'] ? new Date(row['Activated Date']) : null,
                tasks: [],
                bugs: [],
                testCases: [],
                reviews: [],
                calc: {},
                customTags: [],
                iterationPath: row['Iteration Path'] || "",
                devActualTime: parseFloat(row['TimeSheet_DevActualTime']) || 0,
                testActualTime: parseFloat(row['TimeSheet_TestingActualTime']) || 0,
                isBacklog: false,
                pullRequests: []
            };
            const existingStory = existingStoriesMap.get(String(currentStory.id));
            if (existingStory) {
                if (existingStory.customTags) currentStory.customTags = existingStory.customTags;
                if (existingStory.pullRequests) currentStory.pullRequests = existingStory.pullRequests;
            }
            newStories.push(currentStory);
        } else if (row['Work Item Type'] === 'Task' && currentStory) {
            currentStory.tasks.push(row);
        } else if (row['Work Item Type'] === 'Bug' && currentStory) {
            currentStory.bugs.push(row);
        } else if (row['Work Item Type'] === 'Test Case' && currentStory) {
            currentStory.testCases.push({
                id: row['ID'],
                state: row['State']
            });
        } else if (row['Work Item Type'] === 'Review' && currentStory) {
            currentStory.reviews.push({
                id: row['ID'],
                title: row['Title'],
                state: row['State'],
                assignedTo: row['Assigned To'] || "Unassigned"
            });
        }
    });

    // ✅ Guard 2: لو لم يتم بناء أي قصة بعد المعالجة
    if (newStories.length === 0) {
        console.warn('⚠️ processRows: لم يتم بناء أي قصة من الصفوف المستلمة. تم إلغاء التحديث.');
        ui.showToast('⚠️ لم يتم بناء أي قصة. تم إلغاء التحديث لحماية البيانات.', 'error');
        return;
    }

    this.calculateTimelines(newStories);
    db.currentStories = newStories;

    pruneStandupComments();
    if (!skipSave) {
        await this.saveToGitHub();
    }
},
    async processBacklogRows(rows, { skipSave = false, skipRender = false } = {}) {
    // ✅ Guard 1: منع التنفيذ لو الصفوف فاضية
    if (!Array.isArray(rows) || rows.length === 0) {
        console.warn('⚠️ processBacklogRows: لم يتم استلام أي صفوف. تم تخطي تحديث الـ Backlog.');
        return;
    }

    console.log(`Processing ${rows.length} backlog rows`);
    const backlogStories = rows.map(row => {
        const state = row['State'] || "";
        if (!["New", "Approved"].includes(state)) return null;
        const backlogItemType = row['Backlog Item Type'] ?? row['NT.Backlog.Item.Type'] ?? "";
        const area = resolveStoryArea(row['Business Area'], row['Iteration Path'], backlogItemType);
        return {
            id: row['ID'],
            title: row['Title'] || "Untitled",
            type: 'User Story',
            state: state,
            assignedTo: row['Assigned To'] || "Unassigned",
            tester: "Unassigned",
            area: area,
            backlogItemType: String(backlogItemType).trim(),
            priority: parseInt(row['Business Priority']) || 999,
            tags: row['Tags'] ? row['Tags'].split(';').filter(t => t.trim() !== "") : [],
            expectedRelease: row['Release Expected Date'] ? new Date(row['Release Expected Date']) : null,
            branch: "N/A",
            customer: "General",
            changedDate: row['Changed Date'] ? new Date(row['Changed Date']) : null,
            createdDate: row['Created Date'] ? new Date(row['Created Date']) : null,
            tasks: [],
            bugs: [],
            testCases: [],
            reviews: [],
            calc: {},
            customTags: [],
            iterationPath: row['Iteration Path'] || "",
            devActualTime: 0,
            testActualTime: 0,
            isBacklog: true,
            pullRequests: []
        };
    }).filter(s => s !== null);

    // ✅ Guard 2: لو مفيش قصص مؤهلة بعد الفلترة، لا نكتب فوق الـ backlog الحالي
    if (backlogStories.length === 0) {
        console.warn('⚠️ processBacklogRows: لم يتم بناء أي قصة بعد الفلترة. تم إلغاء تحديث الـ Backlog.');
        return;
    }

    // حافظ على customTags وpullRequests الموجودة من قبل
    const existingBacklogMap = new Map((db.backlogStories || []).map(s => [String(s.id), s]));
    backlogStories.forEach(story => {
        const existing = existingBacklogMap.get(String(story.id));
        if (existing) {
            if (existing.customTags) story.customTags = existing.customTags;
            if (existing.pullRequests) story.pullRequests = existing.pullRequests;
        }
    });

    db.backlogStories = backlogStories;

    pruneStandupComments();
    if (!skipSave) {
        await this.saveToGitHub();
        console.log(`Saved ${backlogStories.length} backlog stories`);
    }
    if (!skipRender) {
        ui.renderAll();
    }
},
    calculateTimelines(stories) {
        stories.sort((a, b) => (a.priority || 999) - (b.priority || 999));
        const staffAvailability = {};
        stories.forEach(story => {
            const devTasks = story.tasks.filter(t => ["Development", "DB Modification"].includes(t['Activity']));
            const devHours = devTasks.reduce((acc, t) => {
                const effort = t['State'] === 'To Be Reviewed' ? 0 : parseFloat(t['Original Estimation'] || 0);
                return acc + effort;
            }, 0);
            let devStart = null;
            const activatedDates = devTasks.map(t => t['Activated Date']).filter(d => d).sort();
            if (activatedDates.length > 0) devStart = new Date(activatedDates[0]);
            if (!devStart) {
                story.calc.error = "بانتظار تفعيل التاسكات (No Activated Tasks)";
                story.calc.devEnd = "TBD";
                story.calc.testEnd = "---";
                story.calc.finalEnd = "---";
                return;
            }
            let devActualStart = new Date(Math.max(devStart, staffAvailability[story.assignedTo] || devStart));
            story.calc.devEnd = dateEngine.addWorkingHours(devActualStart, devHours, story.assignedTo);
            staffAvailability[story.assignedTo] = new Date(story.calc.devEnd);
            const testTasks = story.tasks.filter(t => t['Activity'] === 'Testing');
            if (testTasks.length === 0) {
                story.calc.testEnd = "Waiting for Data";
                story.calc.finalEnd = "Waiting for Data";
            } else {
                const prepTasks = testTasks.filter(t => t['Title'].toLowerCase().includes('prep') || t['Activity'] === 'Preparation');
                const actualTestTasks = testTasks.filter(t => !prepTasks.includes(t));
                const prepHours = prepTasks.reduce((acc, t) => acc + (t['State'] === 'To Be Reviewed' ? 0 : parseFloat(t['Original Estimation'] || 0)), 0);
                const actualTestHours = actualTestTasks.reduce((acc, t) => acc + (t['State'] === 'To Be Reviewed' ? 0 : parseFloat(t['Original Estimation'] || 0)), 0);
                let prepStart = null;
                const prepActivatedDates = prepTasks.map(t => t['Activated Date']).filter(d => d).sort();
                if (prepActivatedDates.length > 0) prepStart = new Date(prepActivatedDates[0]);
                let testActualStart;
                let readyForTestDate = new Date(story.calc.devEnd);
                readyForTestDate.setDate(readyForTestDate.getDate() + 1);
                readyForTestDate.setHours(9, 0, 0, 0);
                testActualStart = new Date(Math.max(readyForTestDate, staffAvailability[story.tester] || readyForTestDate));
                if (prepStart && prepStart < story.calc.devEnd) {
                    story.calc.testEnd = dateEngine.addWorkingHours(testActualStart, actualTestHours, story.tester);
                } else {
                    const totalTestHours = prepHours + actualTestHours;
                    story.calc.testEnd = dateEngine.addWorkingHours(testActualStart, totalTestHours, story.tester);
                }
                staffAvailability[story.tester] = new Date(story.calc.testEnd);
                story.calc.finalEnd = new Date(story.calc.testEnd);
            }
            let finalDeliveryDate = new Date(story.calc.testEnd);
            if (story.bugs && story.bugs.length > 0) {
                story.bugs.forEach(bug => {
                    const bugEffort = parseFloat(bug['Original Estimation'] || 0);
                    const bugActivatedDate = bug['Activated Date'] ? new Date(bug['Activated Date']) : null;
                    if (bugActivatedDate && bugEffort > 0) {
                        const bugFinish = dateEngine.addWorkingHours(bugActivatedDate, bugEffort, story.assignedTo);
                        if (bugFinish > finalDeliveryDate) finalDeliveryDate = bugFinish;
                        if (bugFinish > staffAvailability[story.assignedTo]) staffAvailability[story.assignedTo] = new Date(bugFinish);
                    }
                });
            }
            story.calc.finalEnd = finalDeliveryDate;
        });
        currentData = stories;
        ui.renderAll();
    }
};

// =================================================================
// DATE ENGINE
// =================================================================
const dateEngine = {
    isWorkDay(date, person) {
        const day = date.getDay();
        const dateStr = date.toISOString().split('T')[0];
        if (CONFIG.WEEKEND.includes(day)) return false;
        if (db.holidays && db.holidays.includes(dateStr)) return false;
        if (db.vacations.some(v => v.name === person && v.date === dateStr)) return false;
        return true;
    },
    countVacationDaysUntilNow(startDate, personName) {
        if (!startDate) return 0;
        const start = new Date(startDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        start.setHours(0, 0, 0, 0);
        if (start > today) return 0;
        let count = 0;
        let current = new Date(start);
        while (current <= today) {
            if (!this.isWorkDay(current, personName)) count++;
            current.setDate(current.getDate() + 1);
        }
        return count;
    },
    countVacationDays(startDate, endDate, person) {
        if (!(startDate instanceof Date) || !(endDate instanceof Date) || isNaN(startDate) || isNaN(endDate)) return 0;
        let count = 0;
        let current = new Date(startDate);
        while (current <= endDate) {
            if (!this.isWorkDay(current, person)) count++;
            current.setDate(current.getDate() + 1);
        }
        return count;
    },
    addWorkingHours(startDate, hours, person) {
        let result = new Date(startDate);
        let remainingHours = hours;
        while (!this.isWorkDay(result, person)) {
            result.setDate(result.getDate() + 1);
            result.setHours(CONFIG.START_HOUR, 0, 0, 0);
        }
        while (remainingHours > 0) {
            if (this.isWorkDay(result, person)) {
                let currentHour = result.getHours();
                if (currentHour >= CONFIG.START_HOUR && currentHour < CONFIG.END_HOUR) {
                    remainingHours -= (CONFIG.WORKING_HOURS / (CONFIG.END_HOUR - CONFIG.START_HOUR));
                }
            }
            result.setHours(result.getHours() + 1);
            if (result.getHours() >= CONFIG.END_HOUR) {
                result.setDate(result.getDate() + 1);
                result.setHours(CONFIG.START_HOUR, 0, 0, 0);
                while (!this.isWorkDay(result, person)) {
                    result.setDate(result.getDate() + 1);
                }
            }
        }
        return result;
    }
};

// =================================================================
// AREA COMMENT MANAGER
// =================================================================
const areaCommentManager = {
    addComment(area, text) {
        if (!area || !text || !text.trim()) return;
        db.areaComments.push({
            area: area,
            text: text.trim(),
            timestamp: new Date().toLocaleString('ar-EG', { hour12: false })
        });
        dataProcessor.saveToGitHub().then(() => {
            ui.renderKanban();
        }).catch(err => {
            console.error('Failed to save area comment:', err);
            ui.showToast('فشل حفظ التعليق: ' + err.message, 'error');
        });
    },
    openCommentsPopup() {
        const modal = document.getElementById('comments-popup');
        if (!modal) return;
        const filterSelect = document.getElementById('kanban-ba-filter');
        let selectedAreas = Array.from(filterSelect.selectedOptions).map(opt => opt.value);
        if (selectedAreas.length === 0) {
            const allStories = [...currentData.filter(s => !isBacklogStory(s) && isRegularStory(s)), ...db.backlogStories];
            const areas = [...new Set(allStories.map(s => s.area || "General"))].sort();
            this.renderCommentsPopup(areas);
        } else {
            this.renderCommentsPopup(selectedAreas);
        }
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    },
    closeCommentsPopup() {
        const modal = document.getElementById('comments-popup');
        if (modal) modal.classList.add('hidden');
        document.body.style.overflow = 'auto';
    },
    renderCommentsPopup(areas) {
        const content = document.getElementById('comments-popup-content');
        if (!content) return;
        if (!areas || areas.length === 0) {
            content.innerHTML = `<div class="text-center py-10 text-gray-400">لا توجد مناطق محددة.</div>`;
            return;
        }
        let html = '';
        areas.forEach(area => {
            const comments = db.areaComments.filter(c => c.area === area);
            html += `
                <div class="mb-6 border-b border-gray-100 pb-4 last:border-0">
                    <div class="flex justify-between items-center mb-3">
                        <h4 class="font-bold text-indigo-700 text-sm">📍 ${escapeHtml(area)}</h4>
                        <span class="text-xs text-gray-400">${comments.length} تعليق</span>
                    </div>
                    <div class="space-y-2 max-h-60 overflow-y-auto pr-2">
                        ${comments.length === 0 ? '<p class="text-gray-400 text-xs italic">لا توجد تعليقات في هذه المنطقة.</p>' : ''}
                        ${comments.map((c, index) => `
                            <div class="flex justify-between items-start bg-gray-50 p-3 rounded-lg border border-gray-100 comment-item">
                                <div class="flex-1">
                                    <p class="text-sm text-slate-700" style="direction: rtl; text-align: right;">${escapeHtml(c.text)}</p>
                                    <p class="text-[10px] text-gray-400 mt-1">${escapeHtml(c.timestamp)}</p>
                                </div>
                                <button onclick="areaCommentManager.deleteComment('${encodeURIComponent(area)}', ${index})" class="text-red-400 hover:text-red-600 text-sm font-bold ml-2" title="حذف التعليق">✕</button>
                            </div>
                        `).join('')}
                    </div>
                    <div class="mt-3 flex gap-2">
                        <textarea id="area-comment-${area.replace(/\s/g, '')}" 
                                  placeholder="اكتب تعليق عام عن المنطقة..." 
                                  class="form-input flex-1 resize-none"
                                  rows="1"
                                  style="direction: rtl; text-align: right;"></textarea>
                        <button onclick="areaCommentManager.addCommentFromPopup('${encodeURIComponent(area)}')" 
                                class="btn btn-primary whitespace-nowrap">
                            إضافة
                        </button>
                    </div>
                </div>
            `;
        });
        content.innerHTML = html;
    },
    addCommentFromPopup(area) {
    const decodedArea = decodeURIComponent(area); // فك التشفير
    const textarea = document.getElementById(`area-comment-${decodedArea.replace(/\s/g, '')}`);
    if (!textarea) return;
    const text = textarea.value.trim();
    if (!text) return;
    this.addComment(decodedArea, text);   // استخدم النص المفكوك
    textarea.value = '';
    this.openCommentsPopup();
},
    deleteComment(area, index) {
    const decodedArea = decodeURIComponent(area); // فك التشفير
    if (!confirm('هل تريد حذف هذا التعليق؟')) return;
    const comments = db.areaComments.filter(c => c.area === decodedArea);
    if (comments[index]) {
        const commentToDelete = comments[index];
        const globalIndex = db.areaComments.indexOf(commentToDelete);
        if (globalIndex > -1) {
            db.areaComments.splice(globalIndex, 1);
            dataProcessor.saveToGitHub().then(() => {
                this.openCommentsPopup();
                ui.renderKanban();
            }).catch(err => {
                console.error('Failed to delete comment:', err);
                ui.showToast('فشل حذف التعليق: ' + err.message, 'error');
            });
        }
    }
},
    renderAreaComments(areas) {
        return '';
    }
};

// =================================================================
// TIMELINE MANAGER — Merged Story Timeline (HomeVisit Lifecycle + PR Overlays)
// =================================================================
const timelineManager = {
    mode: 'working', // 'working' (Sun-Thu, excl. Fri/Sat) | 'calendar'
    areaSummaryExpanded: false,
    areaSummaryAggMode: 'avg', // 'avg' | 'total'
    _lastAreaStories: [],
    _lastSelectedAreas: [],

    setMode(mode, storyId, containerId) {
        this.mode = mode === 'calendar' ? 'calendar' : 'working';
        const story = currentData.find(item => item.id.toString() === storyId.toString())
            || (db.currentStories || []).find(item => item.id.toString() === storyId.toString())
            || (db.backlogStories || []).find(item => item.id.toString() === storyId.toString());
        if (story) {
            this.render(story, containerId);
        }
    },

    // ---- Working-day (Sun-Thu) vs Calendar duration in ms ----
    calcDurationMs(startMs, endMs, mode = this.mode) {
        if (endMs <= startMs) return 0;
        if (mode === 'calendar') return endMs - startMs;

        const weekends = CONFIG.WEEKEND || [5, 6];
        let total = 0;
        let cur = startMs;
        while (cur < endMs) {
            const d = new Date(cur);
            const day = d.getDay();
            const nextMidnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
            const segEnd = Math.min(endMs, nextMidnight);
            if (!weekends.includes(day)) {
                total += (segEnd - cur);
            }
            cur = segEnd;
        }
        return total;
    },

    formatDuration(ms) {
        if (!ms || ms <= 0) return '0.0d';
        const hours = ms / (1000 * 60 * 60);
        if (hours < 24) return `${hours.toFixed(1)}h`;
        const days = ms / (1000 * 60 * 60 * 24);
        return days >= 100 ? `${days.toFixed(0)}d` : `${days.toFixed(1)}d`;
    },

    isDoneState(state) {
        return state === 'Tested' || state === 'Closed';
    },

    getLinkedPRs(story) {
        const merged = new Map();
        const addPr = (pr) => {
            if (!pr || isIgnoredPR(pr) || !pr.creationDate) return;
            const key = pr.id != null ? String(pr.id) : `${pr.creationDate}-${pr.title || ''}`;
            if (!merged.has(key)) merged.set(key, pr);
        };
        (story.pullRequests || []).forEach(addPr);
        (db.pullRequests || []).forEach(pr => {
            if (pr.linkedStoryId && pr.linkedStoryId.toString() === story.id.toString()) {
                addPr(pr);
            }
        });
        return Array.from(merged.values())
            .map(pr => ({
                ...pr,
                created: new Date(pr.creationDate),
                closed: pr.closedDate ? new Date(pr.closedDate) : new Date()
            }))
            .filter(pr => !isNaN(pr.created.getTime()) && !isNaN(pr.closed.getTime()))
            .sort((a, b) => a.created - b.created);
    },

    // ---- Fetch state history lazily (paginated) and persist ----
    async ensureHistory(storyId) {
        if (!db.workItemHistory) db.workItemHistory = {};
        if (db.workItemHistory[storyId]) return db.workItemHistory[storyId];

        const pat = sessionStorage.getItem('az_pat');
        if (!pat) {
            console.warn('⚠️ No Azure PAT — cannot fetch state history.');
            return null;
        }

        try {
            const authHeader = 'Basic ' + btoa(':' + pat);
            const allUpdates = [];
            let skip = 0;
            while (true) {
                const url = `https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/wit/workItems/${storyId}/updates?$top=200&$skip=${skip}&api-version=6.0`;
                const res = await fetchWithTimeout(url, { headers: { 'Authorization': authHeader } });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const page = Array.isArray(data.value) ? data.value : [];
                allUpdates.push(...page);
                if (page.length < 200) break;
                skip += 200;
            }

            const stateChanges = [];
            allUpdates.forEach(update => {
                const fields = update.fields || {};
                if (fields['System.State']) {
                    const oldVal = fields['System.State'].oldValue;
                    const newVal = fields['System.State'].newValue;
                    if (oldVal !== newVal && newVal) {
                        // ✅ Fix: تنظيف التاريخ الوهمي
                        let revDate = fields['System.ChangedDate']?.newValue || update.revisedDate;
                        if (!revDate || revDate.toString().startsWith('9999')) {
                            revDate = new Date().toISOString();
                        }

                        stateChanges.push({
                            oldState: oldVal || 'New',
                            newState: newVal,
                            changedDate: revDate,
                            changedBy: update.revisedBy?.displayName || 'Unknown'
                        });
                    }
                }
            });

            db.workItemHistory[storyId] = stateChanges;

            // Persist in background (don't await)
            if (currentUser && currentUser.role !== 'viewer') {
                dataProcessor.saveToGitHub().catch(e => console.warn('Failed to save history:', e));
            }

            return stateChanges;
        } catch (e) {
            console.error(`Failed to fetch history for #${storyId}:`, e);
            return null;
        }
    },

    // ---- Build merged timeline segments + HomeVisit KPIs ----
    buildTimelineData(story, mode = this.mode) {
        const storyHistory = db.workItemHistory?.[story.id] || [];
        const prs = this.getLinkedPRs(story);

        const sortedHistory = [...storyHistory]
            .filter(h => h.changedDate)
            .sort((a, b) => new Date(a.changedDate) - new Date(b.changedDate));

        const now = new Date();
        const rawSegments = [];

        if (sortedHistory.length === 0) {
            if (story.createdDate) {
                const created = new Date(story.createdDate);
                if (!isNaN(created.getTime()) && created < now) {
                    rawSegments.push({
                        state: story.state || 'New',
                        start: created,
                        end: now,
                        changedBy: story.assignedTo || 'Created'
                    });
                }
            }
        } else {
            if (sortedHistory[0].oldState && story.createdDate) {
                const created = new Date(story.createdDate);
                const firstTs = new Date(sortedHistory[0].changedDate);
                if (!isNaN(created.getTime()) && created < firstTs) {
                    rawSegments.push({
                        state: sortedHistory[0].oldState,
                        start: created,
                        end: firstTs,
                        changedBy: 'Created'
                    });
                }
            }
            for (let i = 0; i < sortedHistory.length; i++) {
                const change = sortedHistory[i];
                const start = new Date(change.changedDate);
                const end = i + 1 < sortedHistory.length ? new Date(sortedHistory[i + 1].changedDate) : now;
                if (isNaN(start.getTime()) || isNaN(end.getTime())) continue;
                rawSegments.push({
                    state: change.newState,
                    start,
                    end: end > start ? end : start,
                    changedBy: change.changedBy
                });
            }
        }

        if (rawSegments.length === 0) {
            return { segments: [], metrics: null };
        }

        // Stop active time at final Tested/Closed transition (like HomeVisit)
        const isCompleted = this.isDoneState(story.state);
        let completionDate = null;
        if (isCompleted) {
            for (let i = rawSegments.length - 1; i >= 0; i--) {
                if (this.isDoneState(rawSegments[i].state)) {
                    completionDate = rawSegments[i].start;
                } else {
                    break;
                }
            }
        }

        // Phase classification (PO + Backlog + Dev Initial + Rework + Testing + On-Hold + Tested)
        let firstApprovedSeen = false;
        let firstActiveSeen = false;
        let firstResolvedSeen = false;
        let reworkLoops = 0;
        const classified = [];

        for (let i = 0; i < rawSegments.length; i++) {
            const seg = rawSegments[i];

            if (isCompleted && completionDate && seg.start >= completionDate && this.isDoneState(seg.state)) {
                classified.push({
                    ...seg,
                    end: seg.start,
                    phase: 'tested',
                    isMilestone: true
                });
                continue;
            }

            if (seg.end <= seg.start) continue;

            let phase = null;
            let afterActive = firstActiveSeen;
            let afterApproved = firstApprovedSeen || firstActiveSeen;

            if (seg.state === 'New') {
                phase = 'po';
            } else if (seg.state === 'Approved') {
                firstApprovedSeen = true;
                phase = 'backlog';
            } else if (seg.state === 'Active') {
                firstActiveSeen = true;
                if (!firstResolvedSeen) {
                    phase = 'development';
                } else {
                    phase = 'bugfix';
                    if (i > 0 && rawSegments[i - 1].state === 'Resolved') {
                        reworkLoops++;
                    }
                }
            } else if (seg.state === 'Active - With Bugs') {
                firstActiveSeen = true;
                phase = 'bugfix';
                reworkLoops++;
            } else if (seg.state === 'Resolved') {
                firstResolvedSeen = true;
                phase = 'testing';
            } else if (seg.state === 'On-Hold') {
                phase = 'onhold';
            } else if (this.isDoneState(seg.state)) {
                phase = 'tested';
            }

            if (phase) {
                classified.push({ ...seg, phase, afterActive, afterApproved });
            }
        }

        // Split dev & bugfix phases by PRs (review overlays)
        const finalSegments = [];
        classified.forEach(seg => {
            if (seg.isMilestone || (seg.phase !== 'development' && seg.phase !== 'bugfix')) {
                finalSegments.push(seg);
                return;
            }

            const prsInPhase = prs.filter(pr => pr.created < seg.end && pr.closed > seg.start);
            if (prsInPhase.length === 0) {
                finalSegments.push(seg);
                return;
            }

            let cursor = seg.start;
            prsInPhase.forEach(pr => {
                if (pr.closed <= cursor) return;
                const prStart = pr.created > cursor ? pr.created : cursor;
                if (prStart > cursor) {
                    finalSegments.push({
                        phase: seg.phase,
                        subtype: seg.phase === 'development' ? 'development' : 'bugfix',
                        start: cursor,
                        end: prStart,
                        changedBy: seg.changedBy
                    });
                }
                const prEnd = pr.closed < seg.end ? pr.closed : seg.end;
                if (prEnd > prStart) {
                    finalSegments.push({
                        phase: seg.phase,
                        subtype: 'review',
                        start: prStart,
                        end: prEnd,
                        pr,
                        changedBy: pr.createdBy || seg.changedBy
                    });
                    cursor = prEnd;
                }
            });
            if (cursor < seg.end) {
                finalSegments.push({
                    phase: seg.phase,
                    subtype: seg.phase === 'development' ? 'development' : 'bugfix',
                    start: cursor,
                    end: seg.end,
                    changedBy: seg.changedBy
                });
            }
        });

        // Compute HomeVisit + PR metrics
        let poMs = 0;
        let backlogMs = 0;
        let devInitialMs = 0;
        let codeReviewMs = 0;
        let devReworkMs = 0;
        let bugReviewMs = 0;
        let testingMs = 0;
        let onHoldMs = 0;
        let onHoldAfterActiveMs = 0;
        let onHoldAfterApprovedMs = 0;

        finalSegments.forEach(seg => {
            if (seg.isMilestone) {
                seg.durMs = 0;
                return;
            }
            const durMs = this.calcDurationMs(seg.start.getTime(), seg.end.getTime(), mode);
            seg.durMs = durMs;

            if (seg.phase === 'po') {
                poMs += durMs;
            } else if (seg.phase === 'backlog') {
                backlogMs += durMs;
            } else if (seg.phase === 'development') {
                if (seg.subtype === 'review') codeReviewMs += durMs;
                else devInitialMs += durMs;
            } else if (seg.phase === 'bugfix') {
                if (seg.subtype === 'review') bugReviewMs += durMs;
                else devReworkMs += durMs;
            } else if (seg.phase === 'testing') {
                testingMs += durMs;
            } else if (seg.phase === 'onhold') {
                onHoldMs += durMs;
                if (seg.afterActive) onHoldAfterActiveMs += durMs;
                if (seg.afterApproved) onHoldAfterApprovedMs += durMs;
            }
        });

        const reviewTotalMs = codeReviewMs + bugReviewMs;
        const devTotalMs = devInitialMs + codeReviewMs + devReworkMs + bugReviewMs;
        const reworkTotalMs = devReworkMs + bugReviewMs;
        const teamActiveMs = devTotalMs + testingMs + onHoldAfterActiveMs;
        const teamApprovedMs = backlogMs + devTotalMs + testingMs + onHoldAfterApprovedMs;
        const endToEndMs = poMs + backlogMs + devTotalMs + testingMs + onHoldMs;
        const reworkPct = devTotalMs > 0 ? (reworkTotalMs / devTotalMs) * 100 : 0;

        return {
            segments: finalSegments,
            metrics: {
                poMs,
                backlogMs,
                devInitialMs,
                codeReviewMs,
                devReworkMs,
                bugReviewMs,
                reviewTotalMs,
                devTotalMs,
                reworkTotalMs,
                testingMs,
                onHoldMs,
                teamActiveMs,
                teamApprovedMs,
                endToEndMs,
                reworkLoops,
                reworkPct,
                isCompleted,
                completionDate
            }
        };
    },

    buildSegments(story) {
        return this.buildTimelineData(story, this.mode).segments;
    },

    // ---- Render merged timeline HTML ----
    render(story, containerId) {
        const container = document.getElementById(containerId);
        if (!container) return;

        const { segments, metrics } = this.buildTimelineData(story, this.mode);
        if (!segments || segments.length === 0) {
            container.innerHTML = `<div class="text-center text-gray-400 text-sm py-4 italic">No state history available for this story yet.</div>`;
            return;
        }

        const colorMap = {
            po:          '#f59e0b',
            backlog:     '#6366f1',
            development: '#0ea5e9',
            review:      '#8b5cf6',
            testing:     '#10b981',
            bugfix:      '#f43f5e',
            bugreview:   '#f97316',
            onhold:      '#64748b',
            tested:      '#059669'
        };
        const labelMap = {
            po:          'PO (New)',
            backlog:     'Backlog (Approved)',
            development: 'Development',
            review:      'Code Review (PR)',
            testing:     'Testing',
            bugfix:      'Bug Fixing',
            bugreview:   'Bug Review (PR)',
            onhold:      'On Hold',
            tested:      story.state === 'Closed' ? 'Closed' : 'Tested'
        };
        const keyOf = (seg) => {
            if (seg.phase === 'development') return seg.subtype === 'review' ? 'review' : 'development';
            if (seg.phase === 'bugfix') return seg.subtype === 'review' ? 'bugreview' : 'bugfix';
            return seg.phase;
        };

        const renderBarTrack = (trackSegments, trackTitle) => {
            const timed = trackSegments.filter(s => !s.isMilestone && s.end > s.start);
            if (timed.length === 0) return '';

            const minDate = Math.min(...timed.map(s => s.start.getTime()));
            const maxDate = Math.max(...timed.map(s => s.end.getTime()));
            const totalDuration = maxDate - minDate || 1;

            const barsHtml = timed.map(seg => {
                const startMs = seg.start.getTime();
                const endMs = seg.end.getTime();
                const leftPct = ((startMs - minDate) / totalDuration) * 100;
                const widthPct = Math.max(0.4, ((endMs - startMs) / totalDuration) * 100);
                const key = keyOf(seg);
                const color = colorMap[key] || '#94a3b8';
                const durLabel = this.formatDuration(seg.durMs);
                const prTag = seg.pr ? ` #${seg.pr.id}` : '';
                const title = `${labelMap[key]}${prTag} — ${seg.start.toLocaleDateString('en-GB')} → ${seg.end.toLocaleDateString('en-GB')} (${durLabel})`;
                return `<div class="absolute top-0 h-9 flex items-center justify-center text-white text-[9px] font-bold overflow-hidden border-r border-white/40"
                            style="left:${leftPct}%; width:${widthPct}%; background-color:${color};"
                            title="${escapeHtml(title)}">
                            ${widthPct > 10 ? escapeHtml(labelMap[key]) : (widthPct > 5 ? escapeHtml(durLabel) : '')}
                        </div>`;
            }).join('');

            const startDate = new Date(minDate);
            const totalCalDays = Math.max(1, Math.ceil((maxDate - minDate) / (1000 * 60 * 60 * 24)));
            const step = Math.max(1, Math.ceil(totalCalDays / 7));
            const dateMarkers = [];
            for (let i = 0; i <= totalCalDays; i += step) {
                const d = new Date(startDate);
                d.setDate(d.getDate() + i);
                const leftPct = Math.min(100, ((d.getTime() - minDate) / totalDuration) * 100);
                dateMarkers.push(`<div class="absolute top-10 text-[8px] text-gray-400 transform -translate-x-1/2 whitespace-nowrap" style="left:${leftPct}%">
                    ${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}
                </div>`);
            }

            const spanMs = this.calcDurationMs(minDate, maxDate, this.mode);
            return `
                <div class="mb-2">
                    <div class="flex justify-between items-center text-[10px] font-bold text-slate-500 mb-1">
                        <span>${escapeHtml(trackTitle)}</span>
                        <span>Span: ${this.formatDuration(spanMs)}</span>
                    </div>
                    <div class="relative bg-slate-50 rounded-lg px-2 pt-2 border border-slate-100" style="height:64px;">
                        <div class="relative h-9 rounded overflow-hidden bg-slate-200/50">${barsHtml}</div>
                        ${dateMarkers.join('')}
                    </div>
                </div>
            `;
        };

        const hasPreExec = segments.some(s => s.phase === 'po' || s.phase === 'backlog');
        const execSegments = segments.filter(s => !s.isMilestone && s.phase !== 'po' && s.phase !== 'backlog');

        const fullTrackHtml = renderBarTrack(
            segments,
            hasPreExec ? '🌐 Full Lifecycle (PO → Backlog → Execution)' : '⚡ Execution Lifecycle'
        );
        const execZoomTrackHtml = (hasPreExec && execSegments.length > 0)
            ? renderBarTrack(execSegments, '⚡ Execution Zoom (Dev + PR Review + Testing + Rework)')
            : '';

        // Summary KPI pills (HomeVisit + PR Review)
        const m = metrics;
        const kpiCards = [
            { label: 'PO (New)', val: this.formatDuration(m.poMs), cls: 'bg-amber-50 border-amber-200 text-amber-800', show: m.poMs > 0 || hasPreExec },
            { label: 'Backlog (Appr)', val: this.formatDuration(m.backlogMs), cls: 'bg-indigo-50 border-indigo-200 text-indigo-800', show: m.backlogMs > 0 || hasPreExec },
            { label: 'Dev Coding', val: this.formatDuration(m.devInitialMs), cls: 'bg-sky-50 border-sky-200 text-sky-800', show: true },
            { label: 'PR Review', val: this.formatDuration(m.reviewTotalMs), cls: 'bg-violet-50 border-violet-200 text-violet-800', show: m.reviewTotalMs > 0 },
            { label: 'Rework', val: `${this.formatDuration(m.reworkTotalMs)} (${m.reworkLoops})`, cls: 'bg-rose-50 border-rose-200 text-rose-800', show: m.reworkTotalMs > 0 || m.reworkLoops > 0 },
            { label: 'Testing', val: this.formatDuration(m.testingMs), cls: 'bg-emerald-50 border-emerald-200 text-emerald-800', show: true },
            { label: 'Team (Act→Test)', val: this.formatDuration(m.teamActiveMs), cls: 'bg-teal-50 border-teal-200 text-teal-800', show: true },
            { label: 'Team (Appr→Test)', val: this.formatDuration(m.teamApprovedMs), cls: 'bg-purple-50 border-purple-200 text-purple-800', show: m.backlogMs > 0 },
            { label: 'On-Hold', val: this.formatDuration(m.onHoldMs), cls: 'bg-slate-100 border-slate-200 text-slate-700', show: m.onHoldMs > 0 }
        ].filter(c => c.show).map(c => `
            <div class="px-2.5 py-1.5 rounded-lg border ${c.cls} flex flex-col">
                <span class="text-[9px] font-bold uppercase opacity-75">${escapeHtml(c.label)}</span>
                <span class="text-xs font-extrabold">${escapeHtml(c.val)}</span>
            </div>
        `).join('');

        // Mode toggle + Legend
        const uniqueKeys = [...new Set(segments.map(keyOf))];
        const legendHtml = uniqueKeys.map(k => `
            <div class="flex items-center gap-1 text-[10px] font-bold text-slate-600">
                <div class="w-2.5 h-2.5 rounded-sm" style="background-color:${colorMap[k]}"></div>
                <span>${escapeHtml(labelMap[k])}</span>
            </div>
        `).join('');

        const modeToggleHtml = `
            <div class="inline-flex bg-slate-100 border border-slate-200 rounded-lg p-0.5 text-[10px] font-bold">
                <button type="button"
                    onclick="timelineManager.setMode('working', '${story.id}', '${containerId}')"
                    class="px-2 py-0.5 rounded-md transition ${this.mode === 'working' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">
                    Working (Sun–Thu)
                </button>
                <button type="button"
                    onclick="timelineManager.setMode('calendar', '${story.id}', '${containerId}')"
                    class="px-2 py-0.5 rounded-md transition ${this.mode === 'calendar' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">
                    Calendar
                </button>
            </div>
        `;

        // Chronological detail list
        const detailList = segments.map(seg => {
            const key = keyOf(seg);
            const pr = seg.pr;
            const actor = seg.changedBy ? `<span class="text-[9px] text-slate-400">• ${escapeHtml(seg.changedBy)}</span>` : '';
            if (seg.isMilestone) {
                return `<div class="flex justify-between items-center bg-emerald-50/70 rounded-md px-2 py-1 text-[10px] border border-emerald-200">
                    <span class="flex items-center gap-2">
                        <span class="inline-block w-2.5 h-2.5 rounded-full" style="background-color:${colorMap[key]}"></span>
                        <span class="font-bold text-emerald-800">✓ ${escapeHtml(labelMap[key])}</span>
                        ${actor}
                    </span>
                    <span class="font-mono text-emerald-700 font-bold">${seg.start.toLocaleDateString('en-GB')}</span>
                </div>`;
            }
            const durText = this.formatDuration(seg.durMs);
            return `<div class="flex justify-between items-center bg-slate-50 rounded-md px-2 py-1 text-[10px] border border-slate-100">
                <span class="flex items-center gap-1.5 flex-wrap">
                    <span class="inline-block w-2.5 h-2.5 rounded-sm" style="background-color:${colorMap[key]}"></span>
                    <span class="font-bold text-slate-700">${escapeHtml(labelMap[key])}</span>
                    ${pr ? `<span class="text-[9px] text-violet-700 bg-violet-100 px-1 rounded font-mono">#${pr.id}</span>` : ''}
                    ${actor}
                </span>
                <span class="font-mono text-gray-500 whitespace-nowrap">${seg.start.toLocaleDateString('en-GB')} → ${seg.end.toLocaleDateString('en-GB')} <span class="text-slate-700 font-bold">(${durText})</span></span>
            </div>`;
        }).join('');

        container.innerHTML = `
            <div class="mb-3 flex flex-wrap gap-2 items-center justify-between">
                <div class="flex flex-wrap gap-2.5">${legendHtml}</div>
                <div class="flex items-center gap-2">
                    ${modeToggleHtml}
                    <span class="text-[10px] text-slate-600 font-bold bg-slate-100 px-2 py-1 rounded-md">
                        End-to-End: ${this.formatDuration(m.endToEndMs)}
                    </span>
                </div>
            </div>
            <div class="grid grid-cols-3 sm:grid-cols-5 gap-1.5 mb-3">${kpiCards}</div>
            ${fullTrackHtml}
            ${execZoomTrackHtml}
            <div class="mt-3 space-y-1 max-h-56 overflow-y-auto pr-1">${detailList}</div>
        `;
    },

    // ---- Public API: load + render ----
    async loadAndRender(story, containerId) {
        const container = document.getElementById(containerId);
        if (!container) return;

        if (db.workItemHistory?.[story.id] !== undefined) {
            this.render(story, containerId);
            return;
        }

        container.innerHTML = `<div class="text-center text-gray-400 text-sm py-4">
            <div class="w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div>
            Loading state history from Azure...
        </div>`;

        const history = await this.ensureHistory(story.id);
        if (history === null) {
            container.innerHTML = `<div class="text-center text-amber-600 text-sm py-4">⚠️ Could not load history (no Azure PAT or network issue).</div>`;
            return;
        }
        this.render(story, containerId);
    },

    // ---- Area-level Collapsible Summary (Kanban top bar) ----
    toggleAreaSummary() {
        this.areaSummaryExpanded = !this.areaSummaryExpanded;
        this.renderAreaSummary(this._lastAreaStories, this._lastSelectedAreas);
    },

    setAreaSummaryMode(mode) {
        this.mode = mode === 'calendar' ? 'calendar' : 'working';
        this.renderAreaSummary(this._lastAreaStories, this._lastSelectedAreas);
    },

    setAreaSummaryAggMode(aggMode) {
        this.areaSummaryAggMode = aggMode === 'total' ? 'total' : 'avg';
        this.renderAreaSummary(this._lastAreaStories, this._lastSelectedAreas);
    },

    async loadMissingAreaHistory() {
        const pat = sessionStorage.getItem('az_pat');
        if (!pat) {
            ui.showToast('⚠️ No Azure PAT found. Please login/sync with Azure first.', 'error');
            return;
        }
        const missing = (this._lastAreaStories || []).filter(s => db.workItemHistory?.[s.id] === undefined);
        if (missing.length === 0) return;

        const btn = document.getElementById('btn-load-area-history');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `⏳ Loading (0/${missing.length})...`;
        }

        let done = 0;
        const concurrency = 6;
        let idx = 0;
        const worker = async () => {
            while (idx < missing.length) {
                const story = missing[idx++];
                await this.ensureHistory(story.id);
                done++;
                if (btn) btn.innerHTML = `⏳ Loading (${done}/${missing.length})...`;
            }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, () => worker()));
        this.renderAreaSummary(this._lastAreaStories, this._lastSelectedAreas);
    },

    renderAreaSummary(stories = [], selectedAreas = []) {
        const container = document.getElementById('kanban-area-summary');
        if (!container) return;

        this._lastAreaStories = stories;
        this._lastSelectedAreas = selectedAreas;

        if (!stories || stories.length === 0) {
            container.innerHTML = '';
            return;
        }

        const analyzed = [];
        let missingCount = 0;
        stories.forEach(s => {
            const hasHist = db.workItemHistory?.[s.id] !== undefined;
            if (!hasHist) missingCount++;
            if (hasHist || s.createdDate) {
                const { metrics } = this.buildTimelineData(s, this.mode);
                if (metrics) analyzed.push({ story: s, metrics });
            }
        });

        const n = analyzed.length;
        const sum = (fn) => analyzed.reduce((acc, x) => acc + fn(x.metrics), 0);

        const totals = {
            poMs: sum(m => m.poMs),
            backlogMs: sum(m => m.backlogMs),
            devInitialMs: sum(m => m.devInitialMs),
            reviewTotalMs: sum(m => m.reviewTotalMs),
            reworkTotalMs: sum(m => m.reworkTotalMs),
            devTotalMs: sum(m => m.devTotalMs),
            testingMs: sum(m => m.testingMs),
            teamActiveMs: sum(m => m.teamActiveMs),
            teamApprovedMs: sum(m => m.teamApprovedMs),
            onHoldMs: sum(m => m.onHoldMs),
            endToEndMs: sum(m => m.endToEndMs),
            reworkLoops: sum(m => m.reworkLoops),
            reworkStories: analyzed.filter(x => x.metrics.reworkTotalMs > 0 || x.metrics.reworkLoops > 0).length
        };

        const div = n > 0 ? (this.areaSummaryAggMode === 'avg' ? n : 1) : 1;
        const val = (ms) => this.formatDuration(ms / div);
        const reworkPct = totals.devTotalMs > 0 ? (totals.reworkTotalMs / totals.devTotalMs) * 100 : 0;

        const areaLabel = selectedAreas.length === 0
            ? 'All Areas'
            : (selectedAreas.length <= 2 ? selectedAreas.join(', ') : `${selectedAreas.length} Areas Selected`);

        const prefix = this.areaSummaryAggMode === 'avg' ? 'Avg' : 'Total';

        const kpiCards = [
            { label: `${prefix} PO (New)`, val: val(totals.poMs), sub: `Total: ${this.formatDuration(totals.poMs)}`, cls: 'bg-amber-50 border-amber-200 text-amber-800' },
            { label: `${prefix} Backlog (Appr)`, val: val(totals.backlogMs), sub: `Total: ${this.formatDuration(totals.backlogMs)}`, cls: 'bg-indigo-50 border-indigo-200 text-indigo-800' },
            { label: `${prefix} Dev Coding`, val: val(totals.devInitialMs), sub: `Total: ${this.formatDuration(totals.devInitialMs)}`, cls: 'bg-sky-50 border-sky-200 text-sky-800' },
            { label: `${prefix} PR Review`, val: val(totals.reviewTotalMs), sub: `Total: ${this.formatDuration(totals.reviewTotalMs)}`, cls: 'bg-violet-50 border-violet-200 text-violet-800' },
            { label: `${prefix} Rework`, val: `${val(totals.reworkTotalMs)}`, sub: `${reworkPct.toFixed(1)}% of Dev • ${totals.reworkStories}/${n} stories (${totals.reworkLoops} loops)`, cls: 'bg-rose-50 border-rose-200 text-rose-800' },
            { label: `${prefix} Testing`, val: val(totals.testingMs), sub: `Total: ${this.formatDuration(totals.testingMs)}`, cls: 'bg-emerald-50 border-emerald-200 text-emerald-800' },
            { label: `${prefix} Team (Act→Test)`, val: val(totals.teamActiveMs), sub: `Dev + PR + Test + Hold`, cls: 'bg-teal-50 border-teal-200 text-teal-800' },
            { label: `${prefix} Team (Appr→Test)`, val: val(totals.teamApprovedMs), sub: `Backlog + Dev + PR + Test`, cls: 'bg-purple-50 border-purple-200 text-purple-800' },
            { label: `${prefix} On-Hold`, val: val(totals.onHoldMs), sub: `Total: ${this.formatDuration(totals.onHoldMs)}`, cls: 'bg-slate-100 border-slate-200 text-slate-700' },
            { label: `${prefix} End-to-End`, val: val(totals.endToEndMs), sub: `New → Tested`, cls: 'bg-blue-50 border-blue-200 text-blue-800' }
        ];

        // Proportional lifecycle breakdown bar (PO + Backlog + Dev Coding + PR Review + Rework + Testing)
        const barTotal = totals.poMs + totals.backlogMs + totals.devInitialMs + totals.reviewTotalMs + totals.reworkTotalMs + totals.testingMs;
        const barSegs = [
            { label: 'PO', val: totals.poMs, color: '#f59e0b' },
            { label: 'Backlog', val: totals.backlogMs, color: '#6366f1' },
            { label: 'Dev Coding', val: totals.devInitialMs, color: '#0ea5e9' },
            { label: 'PR Review', val: totals.reviewTotalMs, color: '#8b5cf6' },
            { label: 'Rework', val: totals.reworkTotalMs, color: '#f43f5e' },
            { label: 'Testing', val: totals.testingMs, color: '#10b981' }
        ];
        const barHtml = barTotal > 0 ? `
            <div class="mt-3">
                <div class="flex justify-between text-[10px] font-bold text-slate-500 mb-1">
                    <span>📊 Area Lifecycle Breakdown (${prefix})</span>
                    <span>${this.mode === 'working' ? 'Working Days (Sun–Thu)' : 'Calendar Days'}</span>
                </div>
                <div class="h-6 rounded-lg overflow-hidden flex bg-slate-100 border border-slate-200">
                    ${barSegs.map(seg => {
                        const pct = (seg.val / barTotal) * 100;
                        if (pct <= 0.4) return '';
                        return `<div class="h-full flex items-center justify-center text-white text-[9px] font-bold overflow-hidden border-r border-white/30"
                                    style="width:${pct}%; background-color:${seg.color};"
                                    title="${seg.label}: ${val(seg.val)} (${pct.toFixed(1)}%)">
                                    ${pct >= 8 ? `${seg.label} ${pct.toFixed(0)}%` : ''}
                                </div>`;
                    }).join('')}
                </div>
            </div>
        ` : '';

        container.innerHTML = `
            <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <div onclick="timelineManager.toggleAreaSummary()"
                     class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 cursor-pointer hover:bg-slate-50 transition select-none">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="text-sm font-bold text-slate-800">📊 Area Cycle Time &amp; PR Summary</span>
                        <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">${escapeHtml(areaLabel)}</span>
                        <span class="text-[11px] font-semibold text-slate-500">${n}/${stories.length} stories analyzed</span>
                        ${!this.areaSummaryExpanded && n > 0 ? `
                            <div class="hidden md:flex items-center gap-1.5 ml-2">
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">PO: ${val(totals.poMs)}</span>
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-50 text-sky-800 border border-sky-200">Dev: ${val(totals.devInitialMs)}</span>
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-violet-50 text-violet-800 border border-violet-200">PR: ${val(totals.reviewTotalMs)}</span>
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">Test: ${val(totals.testingMs)}</span>
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200">Team(Act→Test): ${val(totals.teamActiveMs)}</span>
                            </div>
                        ` : ''}
                    </div>
                    <div class="flex items-center gap-2">
                        ${missingCount > 0 ? `<span class="text-[10px] font-semibold text-amber-600 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">${missingCount} missing history</span>` : ''}
                        <span class="text-xs font-bold text-indigo-600">${this.areaSummaryExpanded ? '▲ Collapse' : '▼ Expand'}</span>
                    </div>
                </div>
                ${this.areaSummaryExpanded ? `
                    <div class="px-4 pb-4 pt-2 border-t border-slate-100 bg-slate-50/40">
                        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                            <div class="flex flex-wrap items-center gap-2">
                                <div class="inline-flex bg-slate-100 border border-slate-200 rounded-lg p-0.5 text-[10px] font-bold">
                                    <button type="button" onclick="timelineManager.setAreaSummaryAggMode('avg')"
                                        class="px-2.5 py-1 rounded-md transition ${this.areaSummaryAggMode === 'avg' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">
                                        Average / Story
                                    </button>
                                    <button type="button" onclick="timelineManager.setAreaSummaryAggMode('total')"
                                        class="px-2.5 py-1 rounded-md transition ${this.areaSummaryAggMode === 'total' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">
                                        Total Sum
                                    </button>
                                </div>
                                <div class="inline-flex bg-slate-100 border border-slate-200 rounded-lg p-0.5 text-[10px] font-bold">
                                    <button type="button" onclick="timelineManager.setAreaSummaryMode('working')"
                                        class="px-2.5 py-1 rounded-md transition ${this.mode === 'working' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">
                                        Working (Sun–Thu)
                                    </button>
                                    <button type="button" onclick="timelineManager.setAreaSummaryMode('calendar')"
                                        class="px-2.5 py-1 rounded-md transition ${this.mode === 'calendar' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}">
                                        Calendar
                                    </button>
                                </div>
                            </div>
                            ${missingCount > 0 ? `
                                <button type="button" id="btn-load-area-history" onclick="timelineManager.loadMissingAreaHistory()"
                                    class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold shadow-sm transition">
                                    🔄 Load Missing History (${missingCount})
                                </button>
                            ` : ''}
                        </div>
                        ${n > 0 ? `
                            <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                                ${kpiCards.map(c => `
                                    <div class="px-3 py-2 rounded-lg border ${c.cls} flex flex-col justify-between">
                                        <span class="text-[10px] font-bold uppercase opacity-80">${escapeHtml(c.label)}</span>
                                        <span class="text-base font-extrabold my-0.5">${escapeHtml(c.val)}</span>
                                        <span class="text-[9px] opacity-75 truncate" title="${escapeHtml(c.sub)}">${escapeHtml(c.sub)}</span>
                                    </div>
                                `).join('')}
                            </div>
                            ${barHtml}
                        ` : `
                            <div class="text-center py-4 text-xs text-slate-500">
                                No cached state history for the stories in this area yet. Click <b>Load Missing History</b> (with Azure PAT) or open a story to load its timeline.
                            </div>
                        `}
                    </div>
                ` : ''}
            </div>
        `;
    }
};

// =================================================================
// UI RENDERING (UPDATED WITH NEW CLASSES & LIGHT BACKGROUNDS)
// =================================================================
// =================================================================
// WHATSAPP CLIENT HELPER (Client-Side Only: GitHub Pages / Laptop & Mobile)
// Based on the deep-link principle from WhatsAppSender.cs
// =================================================================
const whatsappClient = {
    WINDOW_NAME: 'whatsapp_web_sender',
    AUTO_SEND_KEY: 'delivery_auto_whatsapp',

    isAutoSendEnabled() {
        try {
            const val = localStorage.getItem(this.AUTO_SEND_KEY);
            return val === null ? true : val === 'true';
        } catch (e) {
            return true;
        }
    },

    setAutoSendEnabled(enabled) {
        try {
            localStorage.setItem(this.AUTO_SEND_KEY, enabled ? 'true' : 'false');
        } catch (e) {}
    },

    isMobile() {
        const ua = navigator.userAgent || '';
        if (/Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) {
            return true;
        }
        return false;
    },

    toAsciiDigits(input) {
        return String(input || '')
            .replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660))
            .replace(/[\u06F0-\u06F9]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
    },

    normalizePhone(raw) {
        if (!raw) return '';
        let digits = this.toAsciiDigits(raw).replace(/\D/g, '');
        if (!digits) return '';
        if (digits.startsWith('00')) {
            digits = digits.slice(2);
        }
        // Handle Egyptian local numbers: 010/011/012/015 + 8 digits -> 201...
        if (/^01[0125]\d{8}$/.test(digits)) {
            digits = '20' + digits.slice(1);
        }
        if (digits.length < 8 || digits.length > 15) {
            return '';
        }
        return digits;
    },

    ensureStore() {
        if (!db.deliveryContacts || typeof db.deliveryContacts !== 'object' || Array.isArray(db.deliveryContacts)) {
            db.deliveryContacts = {};
        }
        return db.deliveryContacts;
    },

    getContact(name) {
        const key = String(name || '').trim();
        if (!key) return null;
        const store = this.ensureStore();
        const entry = store[key];
        if (!entry || typeof entry !== 'object') return null;

        const type = entry.type === 'group' ? 'group' : (entry.type === 'phone' ? 'phone' : '');
        const phone = this.normalizePhone(entry.phone || '');
        const groupName = String(entry.groupName || '').trim();

        if (type === 'phone' && phone) {
            return { type: 'phone', phone, groupName: '' };
        }
        if (type === 'group' && groupName) {
            return { type: 'group', phone: '', groupName };
        }
        return null;
    },

    resolveRecipientContact(recipientName, finalText) {
        const directName = String(recipientName || '').trim();
        if (directName) {
            const directContact = this.getContact(directName);
            if (directContact) {
                return { name: directName, contact: directContact };
            }
        }

        const text = String(finalText || '').trim();
        if (!text) return null;

        const store = this.ensureStore();
        const keys = Object.keys(store)
            .map(k => k.trim())
            .filter(Boolean)
            .sort((a, b) => b.length - a.length);

        for (const key of keys) {
            if (text.includes(key)) {
                const contact = this.getContact(key);
                if (contact) {
                    return { name: key, contact };
                }
            }
        }
        return null;
    },

    buildDeliveryMessage(stories) {
        const list = (stories || []).filter(Boolean);
        if (list.length === 0) return '';

        const formatStory = (s) => {
            const lines = [`#${s.id}`];
            if (s.title) lines.push(String(s.title).trim());
            lines.push('*Tested*');
            if (s.area) lines.push(`Area: ${String(s.area).trim()}`);
            return lines.join('\n');
        };

        return list.map(formatStory).join('\n===============\n');
    },

    async copyText(text) {
        const value = String(text || '');
        if (!value) return false;
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(value);
                return true;
            }
        } catch (e) {}

        try {
            const ta = document.createElement('textarea');
            ta.value = value;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            ta.style.top = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        } catch (e) {
            return false;
        }
    },

    showGroupHelperBanner(groupName, messageText) {
        const existing = document.getElementById('wa-group-helper-banner');
        if (existing) existing.remove();

        const banner = document.createElement('div');
        banner.id = 'wa-group-helper-banner';
        banner.dir = 'rtl';
        banner.className = 'fixed bottom-4 right-4 left-4 sm:left-auto sm:w-96 z-[5000] bg-white border-2 border-emerald-500 rounded-xl shadow-2xl p-4 space-y-2.5';
        banner.innerHTML = `
            <div class="flex items-start justify-between gap-2">
                <div>
                    <div class="font-bold text-emerald-700 text-sm">👥 إرسال لجروب واتساب</div>
                    <div class="text-xs text-gray-600 mt-0.5">
                        تم نسخ اسم الجروب: <b class="text-slate-900">${escapeHtml(groupName)}</b> — اعمل Paste (Ctrl+V) في بحث واتساب مباشرةً والرسالة جاهزة.
                    </div>
                </div>
                <button type="button" onclick="this.closest('#wa-group-helper-banner').remove()" class="text-gray-400 hover:text-gray-700 text-lg leading-none font-bold">&times;</button>
            </div>
            <div class="flex flex-wrap gap-2">
                <button type="button" id="wa-copy-group-btn" class="btn btn-outline py-1 px-2.5 text-xs border-emerald-400 text-emerald-700 hover:bg-emerald-50">
                    📋 نسخ اسم الجروب
                </button>
                <button type="button" id="wa-copy-msg-btn" class="btn btn-success py-1 px-2.5 text-xs">
                    📄 نسخ الرسالة
                </button>
            </div>
        `;
        document.body.appendChild(banner);

        banner.querySelector('#wa-copy-group-btn')?.addEventListener('click', async () => {
            await this.copyText(groupName);
            ui.showToast(`تم نسخ اسم الجروب: ${groupName}`, 'success');
        });
        banner.querySelector('#wa-copy-msg-btn')?.addEventListener('click', async () => {
            await this.copyText(messageText);
            ui.showToast('تم نسخ رسالة التسليم', 'success');
        });

        setTimeout(() => {
            if (banner.parentNode) banner.remove();
        }, 25000);
    },

    isAndroid() {
        return /Android/i.test(navigator.userAgent || '');
    },

    buildTargetUrl(phone, encoded) {
        const hasPhone = Boolean(phone);
        if (this.isAndroid()) {
            const fallback = hasPhone
                ? `https://wa.me/${phone}?text=${encoded}`
                : `https://api.whatsapp.com/send?text=${encoded}`;
            const query = hasPhone ? `phone=${phone}&text=${encoded}` : `text=${encoded}`;
            return `intent://send?${query}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
        }
        if (this.isMobile()) {
            return hasPhone
                ? `https://wa.me/${phone}?text=${encoded}`
                : `https://api.whatsapp.com/send?text=${encoded}`;
        }
        return hasPhone
            ? `whatsapp://send?phone=${phone}&text=${encoded}`
            : `whatsapp://send?text=${encoded}`;
    },

    openWhatsAppUrl(url) {
        const raw = String(url || '');
        if (raw.startsWith('whatsapp://') || raw.startsWith('intent://')) {
            const a = document.createElement('a');
            a.href = raw;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            a.remove();
            return true;
        }
        return window.open(raw, '_blank', 'noopener');
    },

    triggerAfterDelivery(stories, recipientName, finalText) {
        if (!this.isAutoSendEnabled()) {
            return { sent: false, reason: 'disabled' };
        }

        const resolved = this.resolveRecipientContact(recipientName, finalText);
        if (!resolved) {
            // No linked phone number or group name -> do not send/open anything.
            return { sent: false, reason: 'missing_contact' };
        }

        const message = this.buildDeliveryMessage(stories);
        if (!message) {
            return { sent: false, reason: 'empty_message' };
        }

        const { name, contact } = resolved;
        const encoded = encodeURIComponent(message);
        const mobile = this.isMobile();

        if (contact.type === 'phone') {
            if (!contact.phone) {
                return { sent: false, reason: 'missing_phone' };
            }
            const url = this.buildTargetUrl(contact.phone, encoded);
            this.openWhatsAppUrl(url);
            return { sent: true, mode: 'phone', name, phone: contact.phone, mobile };
        }

        if (contact.type === 'group') {
            if (!contact.groupName) {
                return { sent: false, reason: 'missing_group_name' };
            }
            this.copyText(contact.groupName);

            const url = this.buildTargetUrl('', encoded);
            this.openWhatsAppUrl(url);
            this.showGroupHelperBanner(contact.groupName, message);
            return { sent: true, mode: 'group', name, groupName: contact.groupName, mobile };
        }

        return { sent: false, reason: 'missing_contact' };
    },

    testContact(idx) {
        const name = deliveryHelper.getRecipients()[idx];
        if (!name) return;

        const typeEl = document.getElementById(`wa-type-${idx}`);
        const valueEl = document.getElementById(`wa-val-${idx}`);
        const type = typeEl?.value || '';
        const rawVal = (valueEl?.value || '').trim();
        const testMsg = `رسالة تجريبية - Iteration Tracker (${name})`;
        const encoded = encodeURIComponent(testMsg);

        if (type === 'phone') {
            const phone = this.normalizePhone(rawVal);
            if (!phone) {
                return ui.showToast('أدخل رقم هاتف صحيح أولاً (مثال: 01012345678 أو 201012345678)', 'error');
            }
            this.openWhatsAppUrl(this.buildTargetUrl(phone, encoded));
            return;
        }

        if (type === 'group') {
            if (!rawVal) {
                return ui.showToast('أدخل اسم الجروب للبحث عنه في واتساب أولاً', 'error');
            }
            this.copyText(rawVal);
            this.openWhatsAppUrl(this.buildTargetUrl('', encoded));
            this.showGroupHelperBanner(rawVal, testMsg);
            return;
        }

        ui.showToast('اختر نوع الربط (رقم هاتف أو جروب) أولاً.', 'error');
    },

    onTypeChange(idx) {
        const typeEl = document.getElementById(`wa-type-${idx}`);
        const valEl = document.getElementById(`wa-val-${idx}`);
        const hintEl = document.getElementById(`wa-hint-${idx}`);
        if (!typeEl || !valEl) return;

        const t = typeEl.value;
        if (t === 'phone') {
            valEl.disabled = false;
            valEl.placeholder = 'مثال: 01012345678 أو 201012345678';
            valEl.setAttribute('dir', 'ltr');
            this.updatePhoneHint(idx);
        } else if (t === 'group') {
            valEl.disabled = false;
            valEl.placeholder = 'اسم الجروب كما يظهر في واتساب...';
            valEl.setAttribute('dir', 'auto');
            if (hintEl) hintEl.textContent = 'سيتم نسخ اسم الجروب تلقائياً وفتح واتساب بالرسالة جاهزة';
        } else {
            valEl.disabled = true;
            valEl.value = '';
            valEl.placeholder = 'غير مرتبط (لن يُفتح واتساب)';
            if (hintEl) hintEl.textContent = '';
        }
    },

    updatePhoneHint(idx) {
        const typeEl = document.getElementById(`wa-type-${idx}`);
        const valEl = document.getElementById(`wa-val-${idx}`);
        const hintEl = document.getElementById(`wa-hint-${idx}`);
        if (!typeEl || !valEl || !hintEl || typeEl.value !== 'phone') return;

        const raw = valEl.value.trim();
        if (!raw) {
            hintEl.textContent = '';
            return;
        }
        const normalized = this.normalizePhone(raw);
        if (normalized) {
            hintEl.className = 'text-[10px] text-emerald-600 mt-0.5 font-mono';
            hintEl.textContent = `✓ ${normalized}`;
        } else {
            hintEl.className = 'text-[10px] text-red-500 mt-0.5';
            hintEl.textContent = 'رقم غير مكتمل (لن يُرسل شيء)';
        }
    },

    openContactsModal() {
        if (currentUser?.role !== 'admin') return;
        const modal = document.getElementById('story-modal');
        const titleEl = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        if (!modal || !titleEl || !body) return;

        const recipients = deliveryHelper.getRecipients();
        const store = this.ensureStore();
        const modeLabel = this.isMobile() ? '📱 هاتف (تطبيق واتساب)' : '💻 لابتوب/كمبيوتر (تطبيق WhatsApp Desktop)';

        titleEl.innerText = '📲 ربط مستلمي التسليم بواتساب';
        body.innerHTML = `
            <div dir="rtl" class="space-y-4">
                <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-900 space-y-1">
                    <div class="font-bold">يعمل من جهة المتصفح (Client-Side) بدون سيرفر — الوضع الحالي: ${modeLabel}</div>
                    <ul class="list-disc pr-4 space-y-0.5 text-emerald-800">
                        <li><b>رقم هاتف:</b> يفتح تطبيق واتساب مباشرة بالرسالة جاهزة (<code>whatsapp://</code> على اللابتوب أو <code>wa.me</code> على الهاتف).</li>
                        <li><b>جروب (بحث بالاسم):</b> ينسخ <b>اسم الجروب</b> للحافظة تلقائياً ويفتح واتساب بالرسالة جاهزة، فتعمل Paste مباشرةً في البحث.</li>
                        <li><b>بدون ربط / رقم غير موجود:</b> يتم التسليم بشكل عادي بدون فتح واتساب.</li>
                    </ul>
                </div>

                <div class="space-y-2.5 max-h-[50vh] overflow-y-auto pl-1">
                    ${recipients.map((name, idx) => {
                        const existing = store[name] || {};
                        const type = existing.type === 'group' ? 'group' : (existing.type === 'phone' ? 'phone' : '');
                        const val = type === 'phone' ? (existing.phone || '') : (type === 'group' ? (existing.groupName || '') : '');
                        const normalized = type === 'phone' ? this.normalizePhone(val) : '';
                        const hintText = type === 'phone'
                            ? (val ? (normalized ? `✓ ${normalized}` : 'رقم غير مكتمل (لن يُرسل شيء)') : '')
                            : (type === 'group' ? 'سيتم نسخ الرسالة وفتح واتساب للبحث عن الجروب بالاسم' : '');
                        const hintCls = type === 'phone'
                            ? (normalized ? 'text-[10px] text-emerald-600 mt-0.5 font-mono' : 'text-[10px] text-red-500 mt-0.5')
                            : 'text-[10px] text-gray-500 mt-0.5';

                        return `
                            <div class="p-3 rounded-lg border border-gray-200 bg-gray-50/70 space-y-2">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <span class="font-bold text-sm text-slate-800">${deliveryHelper.isGroupName(name) ? '👥 ' : ''}${escapeHtml(name)}</span>
                                    <div class="flex items-center gap-1.5">
                                        <select id="wa-type-${idx}" onchange="whatsappClient.onTypeChange(${idx})" class="form-input form-input-sm w-auto py-1 px-2 text-xs bg-white">
                                            <option value="" ${type === '' ? 'selected' : ''}>بدون ربط</option>
                                            <option value="phone" ${type === 'phone' ? 'selected' : ''}>رقم هاتف</option>
                                            <option value="group" ${type === 'group' ? 'selected' : ''}>جروب (بحث بالاسم)</option>
                                        </select>
                                        <button type="button" onclick="whatsappClient.testContact(${idx})" class="btn btn-outline py-1 px-2 text-[11px]" title="تجربة فتح واتساب">
                                            تجربة
                                        </button>
                                    </div>
                                </div>
                                <div>
                                    <input
                                        id="wa-val-${idx}"
                                        type="text"
                                        value="${escapeHtml(val)}"
                                        ${type === '' ? 'disabled' : ''}
                                        dir="${type === 'phone' ? 'ltr' : 'auto'}"
                                        oninput="whatsappClient.updatePhoneHint(${idx})"
                                        placeholder="${type === 'phone' ? 'مثال: 01012345678 أو 201012345678' : (type === 'group' ? 'اسم الجروب كما يظهر في واتساب...' : 'غير مرتبط (لن يُفتح واتساب)')}"
                                        class="form-input form-input-sm bg-white text-xs disabled:bg-gray-100 disabled:text-gray-400"
                                    >
                                    <div id="wa-hint-${idx}" class="${hintCls}">${escapeHtml(hintText)}</div>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>

                <div class="flex justify-end gap-2 pt-3 border-t border-gray-200">
                    <button type="button" onclick="ui.closeModal()" class="btn btn-outline">إلغاء</button>
                    <button type="button" onclick="whatsappClient.saveContactsFromModal()" class="btn btn-success">
                        💾 حفظ الربط على GitHub
                    </button>
                </div>
            </div>
        `;

        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    },

    async saveContactsFromModal() {
        if (currentUser?.role !== 'admin') return;
        const recipients = deliveryHelper.getRecipients();
        const store = this.ensureStore();

        recipients.forEach((name, idx) => {
            const typeEl = document.getElementById(`wa-type-${idx}`);
            const valEl = document.getElementById(`wa-val-${idx}`);
            if (!typeEl || !valEl) return;

            const type = typeEl.value;
            const rawVal = valEl.value.trim();

            if (type === 'phone') {
                const phone = this.normalizePhone(rawVal);
                if (phone) {
                    store[name] = { type: 'phone', phone };
                } else {
                    delete store[name];
                }
            } else if (type === 'group') {
                if (rawVal) {
                    store[name] = { type: 'group', groupName: rawVal };
                } else {
                    delete store[name];
                }
            } else {
                delete store[name];
            }
        });

        ui.closeModal();
        ui.renderDelivery();

        try {
            await dataProcessor.saveToGitHub();
            ui.showToast('تم حفظ أرقام وجروبات واتساب على GitHub ✅', 'success');
        } catch (e) {
            ui.showToast('تم الحفظ محلياً لكن فشل الحفظ على GitHub: ' + e.message, 'error');
        }
    }
};

// =================================================================
// DELIVERY QUICK HELPER
// =================================================================
const deliveryHelper = {
    DEFAULT_PREFIXES: [
        { value: 'تم التسليم ل', label: 'تم التسليم لـ' },
        { value: 'تم التسليم على ', label: 'تم التسليم على' },
        { value: 'تم الارسال ل', label: 'تم الارسال لـ' },
        { value: 'تم الارسال على ', label: 'تم الارسال على' },
        { value: '', label: 'نص حر' }
    ],
    DEFAULT_CHANNELS: [
        { value: 'عبر الواتساب', label: 'عبر الواتساب' },
        { value: '', label: 'بدون وسيلة' },
        { value: 'عبر الايميل', label: 'عبر الايميل' },
        { value: 'على الجروب', label: 'على الجروب' }
    ],
    DEFAULT_RECIPIENTS: [
        'جروب المانيجمنت',
        'الاء',
        'ايمن',
        'كمال',
        'رامي',
        'عرفة',
        'فرغلي',
        'عبدالرحمن منصور',
        'عبدالرحمن',
        'حاتم',
        'عمرو علي',
        'ندا',
        'سعيد',
        'هيثم',
        'مختار'
    ],
    QUICK_NOTES: [
        { label: 'لا يوجد تسليم', text: 'لا يوجد تسليم' },
        { label: 'تقفيل متأخر', text: 'تقفيل متاخر - خلصان من فتره' },
        { label: 'old', text: 'old' }
    ],
    activeStoryId: null,
    selectedStoryIds: new Set(),
    bulkComment: '',
    defaultPrefix: 'تم التسليم ل',
    defaultChannel: 'عبر الواتساب',

    toggleSelectStory(id, event = null) {
        if (event) event.stopPropagation();
        const key = String(id);
        if (this.selectedStoryIds.has(key)) {
            this.selectedStoryIds.delete(key);
        } else {
            this.selectedStoryIds.add(key);
        }
        const bulkInput = document.getElementById('delivery-bulk-comment');
        if (bulkInput) this.bulkComment = bulkInput.value;
        ui.renderDelivery();
    },

    selectAllVisible(ids) {
        const bulkInput = document.getElementById('delivery-bulk-comment');
        if (bulkInput) this.bulkComment = bulkInput.value;
        (ids || []).forEach(id => this.selectedStoryIds.add(String(id)));
        ui.renderDelivery();
    },

    clearSelection() {
        this.selectedStoryIds.clear();
        this.bulkComment = '';
        ui.renderDelivery();
    },

    syncSelectedWithPending(pendingStories) {
        const pendingIds = new Set((pendingStories || []).map(s => String(s.id)));
        this.selectedStoryIds.forEach(id => {
            if (!pendingIds.has(String(id))) {
                this.selectedStoryIds.delete(id);
            }
        });
    },

    isGroupName(name) {
        const clean = String(name || '').trim().toLowerCase();
        return clean.includes('جروب') || clean.includes('group');
    },

    getCustomRecipients() {
        return Array.isArray(db.deliveryPresets)
            ? db.deliveryPresets.map(r => String(r || '').trim()).filter(Boolean)
            : [];
    },

    getRecipients() {
        const seen = new Set();
        const result = [];
        [...this.getCustomRecipients(), ...this.DEFAULT_RECIPIENTS].forEach(name => {
            const clean = name.trim();
            if (clean && !seen.has(clean)) {
                seen.add(clean);
                result.push(clean);
            }
        });
        return result;
    },

    getLastDeliveryText() {
        try {
            const stored = localStorage.getItem('last_delivery_text');
            if (stored && stored.trim()) return stored.trim();
        } catch (e) {}
        if (Array.isArray(db.deliveryLogs) && db.deliveryLogs.length > 0) {
            const last = db.deliveryLogs[db.deliveryLogs.length - 1];
            if (last && last.to) return String(last.to).trim();
        }
        return '';
    },

    setLastDeliveryText(text) {
        if (!text || !text.trim()) return;
        try {
            localStorage.setItem('last_delivery_text', text.trim());
        } catch (e) {}
    },

    buildMessage(prefix, recipient, channel) {
        const r = String(recipient || '').trim();
        if (!r) return '';
        if (!prefix) return r;
        const p = String(prefix);
        const c = String(channel || '').trim();
        const joined = `${p}${r}`;
        return c ? `${joined} ${c}` : joined;
    },

    setActiveStory(id) {
        this.activeStoryId = id ? String(id) : null;
        const badge = document.getElementById('delivery-active-story-badge');
        if (badge) {
            badge.textContent = this.activeStoryId ? `#${this.activeStoryId}` : '—';
        }
        document.querySelectorAll('.delivery-pending-card').forEach(card => {
            if (card.dataset.storyId === this.activeStoryId) {
                card.classList.add('ring-2', 'ring-google-blue/40');
            } else {
                card.classList.remove('ring-2', 'ring-google-blue/40');
            }
        });
    },

    resolveTargetStoryId() {
        if (this.activeStoryId && document.getElementById(`to-${this.activeStoryId}`)) {
            return this.activeStoryId;
        }
        const firstCard = document.querySelector('.delivery-pending-card');
        if (firstCard && firstCard.dataset.storyId) {
            this.setActiveStory(firstCard.dataset.storyId);
            return firstCard.dataset.storyId;
        }
        return null;
    },

    updateDatalist() {
        const dl = document.getElementById('delivery-recipients-datalist');
        if (!dl) return;
        dl.innerHTML = this.getRecipients()
            .map(name => `<option value="${escapeHtml(name)}"></option>`)
            .join('');
    },

    renderQuickBar(pendingStories) {
        const bar = document.getElementById('delivery-quick-bar');
        if (!bar) return;
        const isAdmin = currentUser && currentUser.role === 'admin';
        if (!isAdmin || pendingStories.length === 0) {
            bar.classList.add('hidden');
            bar.innerHTML = '';
            return;
        }

        this.updateDatalist();
        this.syncSelectedWithPending(pendingStories);
        if (!this.activeStoryId || !pendingStories.some(s => String(s.id) === String(this.activeStoryId))) {
            this.activeStoryId = String(pendingStories[0].id);
        }

        const selectedIds = Array.from(this.selectedStoryIds);
        const isBulkMode = selectedIds.length > 0;
        const lastText = this.getLastDeliveryText();
        const customSet = new Set(this.getCustomRecipients());
        const recipients = this.getRecipients();

        bar.className = 'card p-4 border border-google-blue/30 bg-white space-y-3';
        bar.setAttribute('dir', 'rtl');
        bar.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-2.5">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="font-bold text-slate-800 text-sm">⚡ مساعد التسليم السريع</span>
                    ${isBulkMode ? `
                        <span class="text-[11px] bg-google-green-light text-google-green border border-google-green/30 px-2.5 py-0.5 rounded-full font-bold">
                            ✓ تسليم جماعي: تم تحديد ${selectedIds.length} كارت
                        </span>
                    ` : `
                        <span class="text-[11px] bg-google-blue-light text-google-blue px-2 py-0.5 rounded-full font-bold">
                            الكارت المحدد: <span id="delivery-active-story-badge" dir="ltr">#${escapeHtml(this.activeStoryId)}</span>
                        </span>
                    `}
                </div>
                <div class="flex flex-wrap items-center gap-2 text-xs">
                    <label class="text-gray-500 font-medium">البداية:</label>
                    <select id="delivery-global-prefix" onchange="deliveryHelper.defaultPrefix = this.value" class="form-input form-input-sm w-auto py-1 px-2 text-xs">
                        ${this.DEFAULT_PREFIXES.map(p => `<option value="${escapeHtml(p.value)}" ${this.defaultPrefix === p.value ? 'selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}
                    </select>
                    <label class="text-gray-500 font-medium">الوسيلة:</label>
                    <select id="delivery-global-channel" onchange="deliveryHelper.defaultChannel = this.value" class="form-input form-input-sm w-auto py-1 px-2 text-xs">
                        ${this.DEFAULT_CHANNELS.map(c => `<option value="${escapeHtml(c.value)}" ${this.defaultChannel === c.value ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
                    </select>
                    <label class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 cursor-pointer select-none font-medium" title="فتح واتساب تلقائياً عند تأكيد التسليم إذا كان المستلم مرتبطاً برقم أو جروب">
                        <input type="checkbox" ${whatsappClient.isAutoSendEnabled() ? 'checked' : ''} onchange="whatsappClient.setAutoSendEnabled(this.checked)" class="w-3.5 h-3.5 accent-emerald-600 cursor-pointer">
                        <span>واتساب تلقائي</span>
                    </label>
                    <button type="button" onclick="whatsappClient.openContactsModal()" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-all">
                        📲 ربط أرقام/جروبات
                    </button>
                </div>
            </div>

            ${isBulkMode ? `
                <div class="bg-google-green-light/60 border border-google-green/40 rounded-lg p-3 space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span class="font-bold text-google-green">الكروت المحددة (${selectedIds.length}):</span>
                            ${selectedIds.map(id => `
                                <span class="inline-flex items-center gap-1 bg-white border border-google-green/30 text-slate-700 px-2 py-0.5 rounded-md font-mono text-[10px]" dir="ltr">
                                    #${escapeHtml(id)}
                                    <button type="button" onclick="deliveryHelper.toggleSelectStory('${escapeHtml(id)}', event)" class="text-red-400 hover:text-red-600 font-bold" title="إزالة">×</button>
                                </span>
                            `).join('')}
                        </div>
                        <button type="button" onclick="deliveryHelper.clearSelection()" class="text-[11px] font-bold text-gray-500 hover:text-google-red underline">
                            إلغاء التحديد
                        </button>
                    </div>
                    <div class="flex flex-col sm:flex-row gap-2">
                        <input id="delivery-bulk-comment" type="text" value="${escapeHtml(this.bulkComment)}" oninput="deliveryHelper.bulkComment = this.value" onkeydown="if(event.key==='Enter'){event.preventDefault();ui.markDeliveredBulk();}" placeholder="اكتب كومنت التسليم المشترك أو اختر من المستلمين تحت..." class="form-input form-input-sm flex-1 bg-white border-google-green/40 text-xs">
                        <button type="button" onclick="ui.markDeliveredBulk()" class="btn btn-success px-4 py-1.5 text-xs justify-center whitespace-nowrap">
                            ✓ تأكيد تسليم المحددين (${selectedIds.length})
                        </button>
                    </div>
                </div>
            ` : ''}

            <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-[11px] font-bold text-gray-400 ml-1">المستلمون:</span>
                ${recipients.map(name => {
                    const isGroup = this.isGroupName(name);
                    const isCustom = customSet.has(name);
                    const waContact = whatsappClient.getContact(name);
                    const waBadge = waContact
                        ? (waContact.type === 'phone'
                            ? `<span class="text-[10px] mr-1" title="مرتبط برقم: ${escapeHtml(waContact.phone)}">📱</span>`
                            : `<span class="text-[10px] mr-1" title="مرتبط بجروب: ${escapeHtml(waContact.groupName)}">🔍</span>`)
                        : '';
                    const chipTitle = waContact
                        ? (waContact.type === 'phone' ? `واتساب: ${waContact.phone}` : `بحث جروب: ${waContact.groupName}`)
                        : 'غير مرتبط بواتساب (اضغط ربط أرقام/جروبات)';
                    const chipStyle = isGroup
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                        : 'bg-google-blue-light/60 text-google-blue border-google-blue/20 hover:bg-google-blue-light';
                    return `
                        <span class="inline-flex items-center rounded-full border ${chipStyle} text-xs font-medium transition-all overflow-hidden" title="${escapeHtml(chipTitle)}">
                            <button type="button" onclick="deliveryHelper.applyPreset(decodeURIComponent('${encodeURIComponent(name)}'), false)" class="px-2.5 py-1 hover:font-semibold">
                                ${isGroup ? '👥 ' : ''}${escapeHtml(name)}${waBadge}
                            </button>
                            ${isCustom ? `<button type="button" title="حذف من القائمة" onclick="deliveryHelper.removeRecipient(decodeURIComponent('${encodeURIComponent(name)}'))" class="pl-2 pr-1 py-1 text-red-400 hover:text-red-600 font-bold text-[11px]">×</button>` : ''}
                        </span>
                    `;
                }).join('')}
                <div class="inline-flex items-center gap-1 mr-1">
                    <input id="delivery-new-recipient" type="text" placeholder="+ اسم جديد..." onkeydown="if(event.key==='Enter'){event.preventDefault();deliveryHelper.addRecipient();}" class="form-input form-input-sm w-28 py-1 px-2 text-xs rounded-full">
                    <button type="button" onclick="deliveryHelper.addRecipient()" class="px-2.5 py-1 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold">إضافة</button>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-gray-50">
                <span class="text-[11px] font-bold text-gray-400 ml-1">اختصارات سريعة:</span>
                ${this.QUICK_NOTES.map(note => `
                    <button type="button" onclick="deliveryHelper.applyPreset(decodeURIComponent('${encodeURIComponent(note.text)}'), true)" class="px-2.5 py-1 rounded-full border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs font-medium transition-all">
                        ${escapeHtml(note.label)}
                    </button>
                `).join('')}
                ${lastText ? `
                    <button type="button" onclick="deliveryHelper.applyLast()" class="px-2.5 py-1 rounded-full border border-purple-200 bg-purple-50 text-purple-700 hover:bg-purple-100 text-xs font-semibold transition-all mr-auto" title="${escapeHtml(lastText)}">
                        ↺ نفس آخر تسليم: <span class="font-normal">${escapeHtml(lastText.length > 28 ? lastText.slice(0, 28) + '...' : lastText)}</span>
                    </button>
                ` : ''}
            </div>
        `;
    },

    onBuilderChange(id, source = '') {
        const prefixEl = document.getElementById(`prefix-${id}`);
        const nameEl = document.getElementById(`recipient-${id}`);
        const channelEl = document.getElementById(`channel-${id}`);
        const finalEl = document.getElementById(`to-${id}`);
        if (!prefixEl || !nameEl || !channelEl || !finalEl) return;

        const nameVal = nameEl.value.trim();
        if (source === 'recipient' && this.isGroupName(nameVal)) {
            if (prefixEl.value === 'تم التسليم ل') prefixEl.value = 'تم التسليم على ';
            if (prefixEl.value === 'تم الارسال ل') prefixEl.value = 'تم الارسال على ';
            if (channelEl.value === 'عبر الواتساب') channelEl.value = '';
        }

        const built = this.buildMessage(prefixEl.value, nameVal, channelEl.value);
        finalEl.value = built;
        this.setActiveStory(id);
    },

    applyPreset(value, isNote = false) {
        const bulkInput = document.getElementById('delivery-bulk-comment');
        if (this.selectedStoryIds.size > 0 && bulkInput) {
            let text = '';
            if (isNote) {
                text = value;
            } else {
                const isGroup = this.isGroupName(value);
                const prefix = isGroup
                    ? (this.defaultPrefix.includes('الارسال') ? 'تم الارسال على ' : 'تم التسليم على ')
                    : this.defaultPrefix;
                const channel = isGroup ? '' : this.defaultChannel;
                text = this.buildMessage(prefix, value, channel);
            }
            bulkInput.value = text;
            this.bulkComment = text;
            bulkInput.focus();
            bulkInput.classList.add('ring-2', 'ring-google-green');
            setTimeout(() => bulkInput.classList.remove('ring-2', 'ring-google-green'), 900);
            return;
        }

        const targetId = this.resolveTargetStoryId();
        if (!targetId) return ui.showToast('لا توجد كروت بانتظار التسليم حالياً.', 'error');

        const prefixEl = document.getElementById(`prefix-${targetId}`);
        const nameEl = document.getElementById(`recipient-${targetId}`);
        const channelEl = document.getElementById(`channel-${targetId}`);
        const finalEl = document.getElementById(`to-${targetId}`);
        if (!finalEl) return;

        if (isNote) {
            if (prefixEl) prefixEl.value = '';
            if (nameEl) nameEl.value = value;
            if (channelEl) channelEl.value = '';
            finalEl.value = value;
        } else {
            const isGroup = this.isGroupName(value);
            const prefix = isGroup
                ? (this.defaultPrefix.includes('الارسال') ? 'تم الارسال على ' : 'تم التسليم على ')
                : this.defaultPrefix;
            const channel = isGroup ? '' : this.defaultChannel;

            if (prefixEl) prefixEl.value = prefix;
            if (nameEl) nameEl.value = value;
            if (channelEl) channelEl.value = channel;
            finalEl.value = this.buildMessage(prefix, value, channel);
        }

        finalEl.focus();
        finalEl.classList.add('ring-2', 'ring-google-green');
        setTimeout(() => finalEl.classList.remove('ring-2', 'ring-google-green'), 900);
    },

    applyLast(id = null) {
        const text = this.getLastDeliveryText();
        if (!text) return ui.showToast('لا يوجد تسليم سابق لاستخدامه.', 'error');

        const bulkInput = document.getElementById('delivery-bulk-comment');
        if (!id && this.selectedStoryIds.size > 0 && bulkInput) {
            bulkInput.value = text;
            this.bulkComment = text;
            bulkInput.focus();
            bulkInput.classList.add('ring-2', 'ring-purple-400');
            setTimeout(() => bulkInput.classList.remove('ring-2', 'ring-purple-400'), 900);
            return;
        }

        const targetId = id || this.resolveTargetStoryId();
        if (!targetId) return;
        const finalEl = document.getElementById(`to-${targetId}`);
        if (!finalEl) return;
        finalEl.value = text;
        this.setActiveStory(targetId);
        finalEl.focus();
        finalEl.classList.add('ring-2', 'ring-purple-400');
        setTimeout(() => finalEl.classList.remove('ring-2', 'ring-purple-400'), 900);
    },

    handleKeydown(event, id) {
        if (event.key === 'Enter') {
            event.preventDefault();
            ui.markDelivered(id);
        }
    },

    async addRecipient() {
        if (currentUser?.role !== 'admin') return;
        const input = document.getElementById('delivery-new-recipient');
        const name = (input?.value || '').trim();
        if (!name) return;
        if (!Array.isArray(db.deliveryPresets)) db.deliveryPresets = [];
        if (this.getRecipients().includes(name)) {
            return ui.showToast('الاسم موجود بالفعل في القائمة.', 'error');
        }
        db.deliveryPresets.unshift(name);
        if (input) input.value = '';
        ui.renderDelivery();
        try {
            await dataProcessor.saveToGitHub();
            ui.showToast(`تمت إضافة "${name}" لقائمة التسليم السريع.`, 'success');
        } catch (e) {
            ui.showToast('تمت الإضافة محلياً لكن فشل الحفظ على GitHub: ' + e.message, 'error');
        }
    },

    async removeRecipient(name) {
        if (currentUser?.role !== 'admin') return;
        if (!Array.isArray(db.deliveryPresets)) return;
        db.deliveryPresets = db.deliveryPresets.filter(r => String(r).trim() !== String(name).trim());
        if (db.deliveryContacts && typeof db.deliveryContacts === 'object') {
            delete db.deliveryContacts[String(name).trim()];
        }
        ui.renderDelivery();
        try {
            await dataProcessor.saveToGitHub();
            ui.showToast(`تم حذف "${name}".`, 'success');
        } catch (e) {
            ui.showToast('فشل الحفظ على GitHub: ' + e.message, 'error');
        }
    }
};

const ui = {
    showLoader() {
        let loader = document.getElementById('project-loader');
        if (!loader) {
            loader = document.createElement('div');
            loader.id = 'project-loader';
            loader.className = 'fixed inset-0 bg-black/30 flex items-center justify-center z-[3000] hidden';
            loader.innerHTML = `
                <div class="bg-white p-6 rounded-xl shadow-2xl flex items-center gap-4">
                    <div class="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin"></div>
                    <span class="font-bold text-slate-700">صلي ع النبي ...</span>
                </div>
            `;
            document.body.appendChild(loader);
        }
        loader.classList.remove('hidden');
    },
    hideLoader() {
        const loader = document.getElementById('project-loader');
        if (loader) loader.classList.add('hidden');
    },
    showToast(message, type = 'success') {
        const existing = document.querySelector('.toast-message');
        if (existing) existing.remove();
        const toast = document.createElement('div');
        toast.className = `toast-message fixed top-4 right-4 z-[5000] px-6 py-3 rounded-xl shadow-2xl text-white font-bold text-sm transition-all duration-500 ${type === 'success' ? 'bg-google-green' : 'bg-google-red'}`;
        toast.innerText = message;
        document.body.appendChild(toast);
        setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 500); }, 3000);
    },
    switchTab(tabId) {
        document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
        document.getElementById(`tab-${tabId}`).classList.add('active');
        this.renderAll();
    },
    renderSyncStatus() {
        const container = document.getElementById('sync-status-indicator');
        if (!container) return;

        const formatDateTime = (isoStr) => {
            if (!isoStr) return '';
            const d = new Date(isoStr);
            if (isNaN(d.getTime())) return '';
            return d.toLocaleString('en-GB', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hour12: true
            });
        };

        const lastSuccessIso = db.lastSuccessfulSync || null;
        const lastSuccessFormatted = formatDateTime(lastSuccessIso);

        let lastFailure = null;
        try {
            const raw = localStorage.getItem('last_sync_failure');
            if (raw) lastFailure = JSON.parse(raw);
        } catch (e) {
            lastFailure = null;
        }

        const isLastFailed = Boolean(
            lastFailure &&
            lastFailure.failedAt &&
            (!lastSuccessIso || new Date(lastFailure.failedAt) > new Date(lastSuccessIso))
        );

        let html = '';
        if (lastSuccessFormatted) {
            html += `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-google-green-light text-google-green font-medium border border-green-200" dir="rtl">✅ آخر مزامنة ناجحة: <span dir="ltr">${escapeHtml(lastSuccessFormatted)}</span></span>`;
        } else {
            html += `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-gray-100 text-gray-600 font-medium border border-gray-200" dir="rtl">🕒 لم تتم مزامنة ناجحة بعد</span>`;
        }

        if (isLastFailed) {
            const failedFormatted = formatDateTime(lastFailure.failedAt);
            const tooltip = lastFailure.error ? `سبب الفشل: ${lastFailure.error}` : 'فشلت آخر محاولة مزامنة';
            const timePart = failedFormatted ? ` (<span dir="ltr">${escapeHtml(failedFormatted)}</span>)` : '';
            html += `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-google-red-light text-google-red font-semibold border border-red-200" dir="rtl" title="${escapeHtml(tooltip)}">❌ آخر مزامنة فشلت${timePart}</span>`;
        }

        container.innerHTML = html;
    },
    renderAll() {
        this.renderSyncStatus();
        this.renderDashboard();
        this.renderDelivery();
        this.renderSettings();
        this.renderWorkload();
        if (currentUser && currentUser.role === 'viewer') {
            const uploadBtn = document.querySelector("button[onclick*='csv-input']");
            if (uploadBtn) uploadBtn.style.display = 'none';
            const settingsNav = document.querySelector("button[onclick*='settings']");
            if (settingsNav) settingsNav.style.display = 'none';
        }
        const activeTab = document.querySelector('.tab-content.active');
        if (!activeTab) return;
        switch (activeTab.id) {
            case 'tab-daily-activity': this.renderDailyActivity(); break;
            case 'tab-inactive-stories': this.renderInactiveStories(); break;
            case 'tab-kanban': this.renderKanban(); break;
            case 'tab-auditor': this.renderAuditorChecklist(); break;
            case 'tab-pull-requests': this.renderPullRequestsTab(); break;
            default: break;
        }
    },

    // =================================================================
    // PULL REQUEST STATS HELPERS
    // =================================================================
    calculatePRStats() {
        const prs = db.pullRequests || [];

        // ===== Completed PRs (بحساب الـ cycle time) =====
        const completedPRs = prs.filter(pr => pr.status === 'completed' && pr.cycleTimeHours != null);
        const avgCycleTime = completedPRs.length > 0
            ? completedPRs.reduce((s, pr) => s + pr.cycleTimeHours, 0) / completedPRs.length
            : 0;

        // ===== Stalled PRs (> 3 أيام، active، من غير أي approval) =====
        const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
        const now = Date.now();
        const stalePRs = prs.filter(pr => {
            if (pr.status !== 'active') return false;
            if (!pr.creationDate) return false;
            const ageMs = now - new Date(pr.creationDate).getTime();
            if (ageMs < threeDaysMs) return false;
            const hasApproval = (pr.reviewers || []).some(r => r.vote >= 5);
            return !hasApproval;
        });

        // ===== ✅ NEW: Approved but Not Completed =====
        const approvedNotCompletedPRs = prs.filter(pr => {
            if (pr.status !== 'active') return false;
            return (pr.reviewers || []).some(r => r.vote >= 5);
        });

        const activePRs    = prs.filter(pr => pr.status === 'active');
        const abandonedPRs = prs.filter(pr => pr.status === 'abandoned');

        return {
            active: activePRs.length,
            approvedNotCompleted: approvedNotCompletedPRs.length,
            total: prs.length,
            completed: completedPRs.length,
            abandoned: abandonedPRs.length,
            avgCycleTime: avgCycleTime,
            stalePRs: stalePRs,
            approvedNotCompletedPRs: approvedNotCompletedPRs
        };
    },

    showStalePRs() {
        const modal = document.getElementById('story-modal');
        const titleEl = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        const stats = this.calculatePRStats();
        titleEl.innerText = `⚠️ Stale Pull Requests (>3 days, no approval) — ${stats.stalePRs.length}`;

        if (stats.stalePRs.length === 0) {
            body.innerHTML = `<div class="text-center py-10 text-gray-400">لا توجد PRs قديمة. ممتاز! 🎉</div>`;
        } else {
            body.innerHTML = `<div class="space-y-2">${stats.stalePRs.map(pr => {
                const days = Math.floor((Date.now() - new Date(pr.creationDate).getTime()) / (1000 * 60 * 60 * 24));
                return `
                    <div class="bg-google-red-light border border-google-red/30 p-3 rounded-lg">
                        <div class="flex justify-between items-start gap-2">
                            <div class="min-w-0 flex-1">
                                <span class="font-mono text-google-red font-bold">#${pr.id}</span>
                                <span class="text-sm text-slate-700 ml-2">${escapeHtml(pr.title)}</span>
                            </div>
                            <span class="bg-google-red text-white text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap">${days} days</span>
                        </div>
                        <div class="text-xs text-gray-500 mt-1">
                            By ${escapeHtml(pr.createdBy)} · Repo: ${escapeHtml(pr.repository)} · Story: #${pr.linkedStoryId || 'N/A'}
                        </div>
                        <div class="text-xs text-gray-400 mt-1">
                            Reviewers: ${pr.reviewers.map(r => `${escapeHtml(r.name)} (vote: ${r.vote})`).join(', ') || 'None'}
                        </div>
                    </div>
                `;
            }).join('')}</div>`;
        }

        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    },

    renderPullRequestsForStory(story) {
        const prs = story.pullRequests || [];
        if (!prs || prs.length === 0) return '';

        const statusMap = {
            active:    { label: 'Active',    cls: 'bg-blue-100 text-blue-700 border-blue-300' },
            completed: { label: 'Completed', cls: 'bg-green-100 text-green-700 border-green-300' },
            abandoned: { label: 'Abandoned', cls: 'bg-gray-100 text-gray-600 border-gray-300' }
        };

        return `
            <div class="space-y-2">
                <h4 class="font-bold text-indigo-700 border-b pb-1 flex items-center gap-2">
                    🔀 Pull Requests (${prs.length})
                </h4>
                ${prs.map(pr => {
                    const cfg = statusMap[pr.status] || statusMap.active;
                    const created = pr.creationDate ? new Date(pr.creationDate).toLocaleDateString('en-GB') : '—';
                    const cycle = (pr.cycleTimeHours != null) ? `${pr.cycleTimeHours.toFixed(1)}h` : '—';
                    return `
                        <div class="flex justify-between items-start text-[11px] bg-white border border-indigo-100 p-2 rounded-lg shadow-sm gap-2">
                            <div class="flex flex-col min-w-0 flex-1">
                                <div class="flex items-center gap-2">
                                    <span class="font-mono text-indigo-600 font-bold">#${pr.id}</span>
                                    <span class="text-slate-700 truncate" title="${escapeHtml(pr.title)}">${escapeHtml(pr.title)}</span>
                                </div>
                                <span class="text-gray-400 text-[9px] mt-1">Created: ${created} · by ${escapeHtml(pr.createdBy)} · Repo: ${escapeHtml(pr.repository)}</span>
                                ${pr.reviewers && pr.reviewers.length > 0 ? `
                                    <span class="text-gray-400 text-[9px] mt-0.5">👥 ${pr.reviewers.map(r => `${escapeHtml(r.name)} (${r.vote >= 5 ? '✅' : r.vote <= -5 ? '❌' : '⏳'})`).join(' · ')}</span>
                                ` : ''}
                            </div>
                            <div class="flex flex-col items-end gap-1 shrink-0">
                                <span class="px-2 py-0.5 rounded-full text-[9px] font-bold border ${cfg.cls}">${cfg.label}</span>
                                <span class="text-[9px] text-gray-500 font-mono">⏱ ${cycle}</span>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    },

    // =================================================================
    // PULL REQUEST ANALYTICS — NEW VIEW
    // =================================================================
    calculatePRStatsByArea() {
        const prs = db.pullRequests || [];
        const storyMap = new Map();
        const childItemMap = new Map();
        const childToParent = new Map();

        const getItemId = (item) => {
            if (!item) return null;
            const id = item.ID ?? item.id ?? item.Id;
            return id != null ? id.toString() : null;
        };

        const indexStory = (story) => {
            if (!story) return;
            const storyId = getItemId(story);
            if (!storyId) return;
            storyMap.set(storyId, story);
            const indexChild = (child) => {
                const childId = getItemId(child);
                if (!childId) return;
                childItemMap.set(childId, child);
                childToParent.set(childId, story);
            };
            (story.tasks || []).forEach(indexChild);
            (story.bugs || []).forEach(indexChild);
            (story.testCases || []).forEach(indexChild);
            (story.reviews || []).forEach(indexChild);
        };

        (db.currentStories || []).forEach(indexStory);
        (db.backlogStories || []).forEach(indexStory);

        const TEAM_NAME_TO_AREA = {
            'registration team':  'Registration',
            'internallab team':   'Internal lab',
            'internal lab team':  'Internal lab',
            'front team':         'Front and Financial'
        };

        const resolveAreaFromWorkItem = (item, { allowGeneral = true } = {}) => {
            if (!item) return allowGeneral ? 'General' : null;

            const type = String(item.type || item['Work Item Type'] || '').trim();
            if (/^support\s*log$/i.test(type)) return 'Support Log';

            let area = String(item.area ?? item['Business Area'] ?? '').trim();
            const path = String(item.iterationPath ?? item['Iteration Path'] ?? '').trim();

            if (!area && !path && !allowGeneral) return null;
            if (area.toLowerCase() === 'integration') area = 'LDM Integration';

            if (!area) {
                area = path.includes('\\') ? path.split('\\')[0].trim() : path.trim();
                if (area.toLowerCase() === 'integration') area = 'LDM Integration';
            }

            if (area && area.toUpperCase() === 'LDM' && path.includes('\\')) {
                const segments = path.split('\\').map(s => s.trim()).filter(Boolean);
                if (segments.length > 1) {
                    area = segments[1];
                    if (area.toLowerCase() === 'integration') area = 'LDM Integration';
                }
            }

            if (area) {
                const mapped = TEAM_NAME_TO_AREA[area.trim().toLowerCase()];
                if (mapped) area = mapped;
                area = applyMobileAppTeamSplit(area, item.backlogItemType ?? item['Backlog Item Type'] ?? item['NT.Backlog.Item.Type']);
            }

            return area || (allowGeneral ? 'General' : null);
        };

        // ✅ Helper to resolve area for ANY linked Work Item ID (including standalone Bugs/Tasks)
        const resolveAreaFromId = (id, visited = new Set()) => {
            if (!id) return null;
            id = id.toString();
            if (visited.has(id)) return null;
            visited.add(id);

            // 1. Check storyMap (User Story/CR/Support log)
            if (storyMap.has(id)) {
                return resolveAreaFromWorkItem(storyMap.get(id), { allowGeneral: false });
            }

            // 2. Check childItemMap (Task/Bug/Test Case/Review attached to a story)
            if (childItemMap.has(id)) {
                const child = childItemMap.get(id);
                const childArea = resolveAreaFromWorkItem(child, { allowGeneral: false });
                if (childArea) return childArea;

                const parent = childToParent.get(id);
                if (parent) {
                    return resolveAreaFromWorkItem(parent, { allowGeneral: false });
                }
            }

            // 3. Check db.workItemsMap (standalone items or not in current query)
            if (db.workItemsMap && db.workItemsMap[id]) {
                const wi = db.workItemsMap[id];
                const pseudoItem = {
                    id: wi.id,
                    type: wi.type,
                    area: wi.area,
                    iterationPath: wi.iterationPath,
                    'Business Area': wi.area,
                    'Iteration Path': wi.iterationPath
                };
                const wiArea = resolveAreaFromWorkItem(pseudoItem, { allowGeneral: false });
                if (wiArea) return wiArea;

                // If no area/iteration path, check its parent (e.g. Epic/Feature)
                if (wi.parentId) {
                    const parentArea = resolveAreaFromId(wi.parentId, visited);
                    if (parentArea) return parentArea;
                }
            }

            return null;
        };

        const areaMap = {};
        const now = Date.now();
        const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

        const ensureArea = (area) => {
            if (!areaMap[area]) {
                areaMap[area] = {
                    area,
                    total: 0, active: 0, completed: 0, abandoned: 0,
                    approved: 0, stalled: 0, stalledDaysTotal: 0,
                    approvedNotCompleted: 0,
                    cycleTimes: [], prs: []
                };
            }
            return areaMap[area];
        };

        prs.forEach(pr => {
            let area = 'Unlinked';
            const prTitle = (pr.title || '').trim();
            const prRepo  = (pr.repository || '').trim();

            // 1) الأولوية القصوى: الربط الفعلي بالـ Work Items على Azure
            const azureIds = Array.isArray(pr.linkedWorkItemIds) ? pr.linkedWorkItemIds : [];
            for (const wid of azureIds) {
                const resolvedArea = resolveAreaFromId(wid);
                if (resolvedArea) {
                    area = resolvedArea;
                    break;
                }
            }

            // 2) حل ثانوي: الـ IDs المستخرجة من العنوان / الـ Branch أو linkedStoryId القديم
            if (area === 'Unlinked') {
                const fallbackIds = [
                    ...(Array.isArray(pr.fallbackWorkItemIds) ? pr.fallbackWorkItemIds : []),
                    ...(pr.linkedStoryId ? [pr.linkedStoryId] : [])
                ];
                for (const wid of fallbackIds) {
                    const resolvedArea = resolveAreaFromId(wid);
                    if (resolvedArea) {
                        area = resolvedArea;
                        break;
                    }
                }
            }

            // 3) حل ثانوي أخير: قواعد العنوان ثم اسم الـ Repository
            if (area === 'Unlinked') {
                if (/^(SL|Support\s*Log)(?:\b|_)/i.test(prTitle)) {
                    area = 'Support Log';
                } else if (/^integration(?:\b|_|\/|-)/i.test(prTitle)) {
                    area = 'LDM Integration';
                } else if (prRepo && prRepo.toUpperCase() !== 'LDM') {
                    area = prRepo;
                }
            }

            const a = ensureArea(area);
            a.total++;
            a.prs.push(pr);

            const hasApproval = (pr.reviewers || []).some(r => r.vote >= 5);
            if (hasApproval) a.approved++;

            if (pr.status === 'active') {
                a.active++;
                if (hasApproval) {
                    a.approvedNotCompleted++;
                }
                if (pr.creationDate && !hasApproval) {
                    const ageMs = now - new Date(pr.creationDate).getTime();
                    if (ageMs >= THREE_DAYS) {
                        a.stalled++;
                        a.stalledDaysTotal += Math.floor(ageMs / (1000 * 60 * 60 * 24));
                    }
                }
            } else if (pr.status === 'completed') {
                a.completed++;
                if (pr.cycleTimeHours != null) a.cycleTimes.push(pr.cycleTimeHours);
            } else if (pr.status === 'abandoned') {
                a.abandoned++;
            }
        });

        return Object.values(areaMap).map(a => ({
            ...a,
            avgCycleTime: a.cycleTimes.length > 0
                ? a.cycleTimes.reduce((s, v) => s + v, 0) / a.cycleTimes.length
                : null,
            avgStalledDays: a.stalled > 0 ? a.stalledDaysTotal / a.stalled : 0
        })).sort((a, b) => b.total - a.total);
    },
    
    renderPullRequestsTab() {
        const container = document.getElementById('pr-container');
        if (!container) return;

        const prStats = this.calculatePRStats();
        const areaStats = this.calculatePRStatsByArea();

        // ===== 🔥 كروت كبيرة: Active + Approved Not Completed + شريط أرقام صغيرة =====
        const summaryHtml = `
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div class="bg-gradient-to-br from-blue-100 to-blue-200 p-6 rounded-2xl shadow-lg text-slate-800">
                    <div class="text-[11px] opacity-70 font-bold uppercase tracking-wider">Active</div>
                    <div class="text-6xl font-black mt-2 text-blue-700">${prStats.active}</div>
                    <div class="text-[10px] mt-3 bg-white/60 inline-block px-2 py-0.5 rounded font-bold">
                        Open PRs · needs review / merge
                    </div>
                </div>
                <div class="bg-gradient-to-br from-teal-100 to-teal-200 p-6 rounded-2xl shadow-lg text-slate-800">
                    <div class="text-[11px] opacity-70 font-bold uppercase tracking-wider">Approved · Not Completed</div>
                    <div class="text-6xl font-black mt-2 text-teal-700">${prStats.approvedNotCompleted}</div>
                    <div class="text-[10px] mt-3 bg-white/60 inline-block px-2 py-0.5 rounded font-bold">
                        ✅ معتمدة — مستنية merge
                    </div>
                </div>
            </div>

            <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-6">
                <div class="bg-white border border-gray-200 p-3 rounded-xl shadow-sm">
                    <div class="text-[9px] text-gray-500 font-bold uppercase tracking-wider">Total</div>
                    <div class="text-2xl font-bold mt-1 text-slate-700">${prStats.total}</div>
                </div>
                <div class="bg-white border border-gray-200 p-3 rounded-xl shadow-sm">
                    <div class="text-[9px] text-gray-500 font-bold uppercase tracking-wider">Completed</div>
                    <div class="text-2xl font-bold mt-1 text-green-600">${prStats.completed}</div>
                </div>
                <div class="bg-white border border-gray-200 p-3 rounded-xl shadow-sm">
                    <div class="text-[9px] text-gray-500 font-bold uppercase tracking-wider">Abandoned</div>
                    <div class="text-2xl font-bold mt-1 text-gray-500">${prStats.abandoned}</div>
                </div>
                <div class="bg-white border border-gray-200 p-3 rounded-xl shadow-sm">
                    <div class="text-[9px] text-gray-500 font-bold uppercase tracking-wider">Avg Cycle</div>
                    <div class="text-2xl font-bold mt-1 text-teal-600">${prStats.avgCycleTime.toFixed(1)}h</div>
                </div>
                <div onclick="ui.showStalePRs()"
                     class="bg-white border ${prStats.stalePRs.length > 0 ? 'border-red-300' : 'border-gray-200'} p-3 rounded-xl shadow-sm cursor-pointer hover:border-red-400">
                    <div class="text-[9px] text-gray-500 font-bold uppercase tracking-wider">Stalled &gt;3d</div>
                    <div class="text-2xl font-bold mt-1 ${prStats.stalePRs.length > 0 ? 'text-red-600' : 'text-gray-400'}">${prStats.stalePRs.length}</div>
                </div>
            </div>
        `;

        if (areaStats.length === 0) {
            container.innerHTML = summaryHtml + `<div class="text-center py-20 text-gray-400">No Pull Requests found. Sync with Azure to load them.</div>`;
            return;
        }

        const cardsHtml = areaStats.map(a => {
            const hasStalled = a.stalled > 0;
            const hasApprovedPending = a.approvedNotCompleted > 0;
            const alertBorder = (hasStalled || hasApprovedPending) ? 'border-orange-200' : 'border-gray-100';

            return `
                <div class="card p-5 border-2 ${alertBorder} hover:border-google-blue transition cursor-pointer"
                     onclick="ui.showAreaPRDetails('${encodeURIComponent(a.area)}')">

                    <div class="flex justify-between items-start mb-3">
                        <div class="min-w-0 flex-1 pr-2">
                            <h3 class="font-bold text-lg text-slate-800 truncate" title="${escapeHtml(a.area)}">📍 ${escapeHtml(a.area)}</h3>
                            <p class="text-[10px] uppercase font-bold ${hasApprovedPending ? 'text-teal-600' : hasStalled ? 'text-red-600' : 'text-green-600'} mt-0.5">
                                ${hasApprovedPending ? `🔔 ${a.approvedNotCompleted} ready to merge` : hasStalled ? `⚠️ ${a.stalled} stalled` : '✅ All clear'}
                            </p>
                        </div>
                    </div>

                    <!-- 🔥 رقمين كبار: Active + Approved Not Completed -->
                    <div class="grid grid-cols-2 gap-3 mb-3">
                        <div class="bg-gradient-to-br from-blue-50 to-blue-100 border border-blue-200 p-3 rounded-xl text-center">
                            <div class="text-[9px] text-blue-700 font-bold uppercase tracking-wider">Active</div>
                            <div class="text-4xl font-black text-blue-700 leading-none mt-1">${a.active}</div>
                        </div>
                        <div class="bg-gradient-to-br from-teal-50 to-teal-100 border border-teal-200 p-3 rounded-xl text-center">
                            <div class="text-[9px] text-teal-700 font-bold uppercase tracking-wider leading-tight">Approved<br>Not Completed</div>
                            <div class="text-4xl font-black text-teal-700 leading-none mt-1">${a.approvedNotCompleted}</div>
                        </div>
                    </div>

                    <!-- 📊 شريط أرقام صغيرة -->
                    <div class="flex justify-between gap-1 text-[10px] bg-slate-50 p-2 rounded-lg border border-slate-100">
                        <div class="flex flex-col items-center">
                            <span class="text-gray-400 uppercase font-bold text-[8px]">Total</span>
                            <span class="text-xs font-bold text-slate-700">${a.total}</span>
                        </div>
                        <div class="flex flex-col items-center">
                            <span class="text-gray-400 uppercase font-bold text-[8px]">Done</span>
                            <span class="text-xs font-bold text-green-600">${a.completed}</span>
                        </div>
                        <div class="flex flex-col items-center">
                            <span class="text-gray-400 uppercase font-bold text-[8px]">Aband.</span>
                            <span class="text-xs font-bold text-gray-500">${a.abandoned}</span>
                        </div>
                        <div class="flex flex-col items-center">
                            <span class="text-gray-400 uppercase font-bold text-[8px]">Stalled</span>
                            <span class="text-xs font-bold ${hasStalled ? 'text-red-600' : 'text-gray-400'}">${a.stalled}</span>
                        </div>
                        <div class="flex flex-col items-center">
                            <span class="text-gray-400 uppercase font-bold text-[8px]">Cycle</span>
                            <span class="text-xs font-bold text-teal-600">${a.avgCycleTime != null ? a.avgCycleTime.toFixed(1) + 'h' : '—'}</span>
                        </div>
                    </div>

                    <div class="mt-3 pt-2 border-t border-gray-100 text-center text-[10px] font-bold text-google-blue">View Details →</div>
                </div>
            `;
        }).join('');

        container.innerHTML = summaryHtml + `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">${cardsHtml}</div>`;
    },

    showAreaPRDetails(encodedAreaName) {
        const areaName = decodeURIComponent(encodedAreaName);
        const stats = this.calculatePRStatsByArea();
        const areaStats = stats.find(a => a.area === areaName);
        if (!areaStats) return;

        const modal = document.getElementById('story-modal');
        const title = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        title.innerText = `🔀 ${areaName} — ${areaStats.total} PRs`;

        const statusMap = {
            active:    { label: 'Active',    cls: 'bg-blue-100 text-blue-700 border-blue-300' },
            completed: { label: 'Completed', cls: 'bg-green-100 text-green-700 border-green-300' },
            abandoned: { label: 'Abandoned', cls: 'bg-gray-100 text-gray-600 border-gray-300' },
            unknown:   { label: 'Unknown',   cls: 'bg-slate-100 text-slate-500 border-slate-300' }
        };
        const statusOrder = { active: 0, completed: 1, abandoned: 2, unknown: 3 };
        const now = Date.now();
        const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

        const enriched = areaStats.prs.map(pr => {
            const hasApproval = (pr.reviewers || []).some(r => r.vote >= 5);
            const ageDays = pr.creationDate ? Math.floor((now - new Date(pr.creationDate).getTime()) / (1000 * 60 * 60 * 24)) : null;
            const isStalled = pr.status === 'active' && pr.creationDate &&
                (now - new Date(pr.creationDate).getTime()) >= THREE_DAYS && !hasApproval;
            const isApprovedPending = pr.status === 'active' && hasApproval;
            return { ...pr, hasApproval, ageDays, isStalled, isApprovedPending };
        }).sort((a, b) => {
            if (a.isStalled !== b.isStalled) return a.isStalled ? -1 : 1;
            if (a.isApprovedPending !== b.isApprovedPending) return a.isApprovedPending ? -1 : 1;
            const sa = statusOrder[a.status] ?? 3;
            const sb = statusOrder[b.status] ?? 3;
            if (sa !== sb) return sa - sb;
            return (b.creationDate ? new Date(b.creationDate).getTime() : 0) -
                   (a.creationDate ? new Date(a.creationDate).getTime() : 0);
        });

        const summaryBar = `
            <div class="grid grid-cols-2 gap-3 mb-3">
                <div class="bg-gradient-to-br from-blue-100 to-blue-200 p-4 rounded-xl text-center">
                    <div class="text-[10px] text-blue-700 font-bold uppercase tracking-wider">Active</div>
                    <div class="text-4xl font-black text-blue-700 leading-none mt-1">${areaStats.active}</div>
                </div>
                <div class="bg-gradient-to-br from-teal-100 to-teal-200 p-4 rounded-xl text-center">
                    <div class="text-[10px] text-teal-700 font-bold uppercase tracking-wider">Approved · Not Completed</div>
                    <div class="text-4xl font-black text-teal-700 leading-none mt-1">${areaStats.approvedNotCompleted}</div>
                </div>
            </div>
            <div class="grid grid-cols-2 md:grid-cols-5 gap-2 mb-4 text-xs">
                <div class="bg-slate-50 p-2 rounded text-center"><div class="text-[9px] text-slate-500 font-bold uppercase">Total</div><div class="text-sm font-bold text-slate-700">${areaStats.total}</div></div>
                <div class="bg-slate-50 p-2 rounded text-center"><div class="text-[9px] text-slate-500 font-bold uppercase">Completed</div><div class="text-sm font-bold text-green-600">${areaStats.completed}</div></div>
                <div class="bg-slate-50 p-2 rounded text-center"><div class="text-[9px] text-slate-500 font-bold uppercase">Approved</div><div class="text-sm font-bold text-teal-600">${areaStats.approved}</div></div>
                <div class="bg-slate-50 p-2 rounded text-center"><div class="text-[9px] text-slate-500 font-bold uppercase">Abandoned</div><div class="text-sm font-bold text-gray-500">${areaStats.abandoned}</div></div>
                <div class="bg-slate-50 p-2 rounded text-center"><div class="text-[9px] text-slate-500 font-bold uppercase">Stalled</div><div class="text-sm font-bold ${areaStats.stalled > 0 ? 'text-red-600' : 'text-gray-400'}">${areaStats.stalled}</div></div>
            </div>
            <div class="flex justify-between items-center text-xs bg-slate-50 p-2 rounded mb-4">
                <span class="font-bold text-slate-600">⏱ Avg Cycle Time:</span>
                <span class="font-mono font-bold text-teal-700">${areaStats.avgCycleTime != null ? areaStats.avgCycleTime.toFixed(1) + 'h' : '—'}</span>
            </div>
        `;

        const prsHtml = enriched.map(pr => {
            const cfg = statusMap[pr.status] || statusMap.unknown;
            const created = pr.creationDate ? new Date(pr.creationDate).toLocaleDateString('en-GB') : '—';
            const cycle = pr.cycleTimeHours != null ? pr.cycleTimeHours.toFixed(1) + 'h' : '—';
            const isApprovedPending = pr.isApprovedPending;
            const cardBg = pr.isStalled ? 'bg-red-50 border-red-300'
                          : isApprovedPending ? 'bg-teal-50 border-teal-300'
                          : 'bg-white border-gray-200';
            return `
                <div class="p-3 border rounded-lg mb-2 ${cardBg}">
                    <div class="flex justify-between items-start gap-2">
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="font-mono font-bold text-indigo-600">#${pr.id}</span>
                                <span class="px-2 py-0.5 rounded text-[10px] font-bold border ${cfg.cls}">${cfg.label}</span>
                                ${pr.isStalled ? `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-red-500 text-white">⚠️ STALLED ${pr.ageDays}d</span>` : ''}
                                ${isApprovedPending ? `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-teal-500 text-white">✅ READY TO MERGE</span>` : ''}
                                ${pr.hasApproval && !isApprovedPending ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-green-100 text-green-700 border border-green-300">👍 Approved</span>' : ''}
                            </div>
                            <div class="text-sm font-medium text-slate-700 mt-1 break-words">${escapeHtml(pr.title)}</div>
                            <div class="text-[11px] text-gray-500 mt-1">
                                By ${escapeHtml(pr.createdBy)} · Repo: ${escapeHtml(pr.repository)} · Story: #${pr.linkedStoryId || 'N/A'}
                            </div>
                            ${pr.reviewers && pr.reviewers.length > 0 ? `
                                <div class="text-[11px] text-gray-500 mt-0.5">
                                    👥 ${pr.reviewers.map(r => `${escapeHtml(r.name)} (${r.vote >= 5 ? '✅' : r.vote <= -5 ? '❌' : '⏳'})`).join(' · ')}
                                </div>
                            ` : ''}
                        </div>
                        <div class="text-right shrink-0">
                            <div class="text-[10px] text-gray-400 uppercase font-bold">Created</div>
                            <div class="text-xs font-bold text-slate-700">${created}</div>
                            <div class="text-[10px] text-gray-400 uppercase font-bold mt-1">Cycle</div>
                            <div class="text-xs font-mono font-bold ${pr.cycleTimeHours != null ? 'text-teal-700' : 'text-gray-400'}">${cycle}</div>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        body.innerHTML = summaryBar + (prsHtml || '<div class="text-center py-10 text-gray-400">No PRs in this area.</div>');
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    },

    renderDashboard() {
        const container = document.getElementById('dashboard-container');
        if (!container) return;
        const activeStories = currentData.filter(s => s.state !== 'Tested' && s.state !== 'Closed' && !isBacklogStory(s) && isRegularStory(s));
        const activeDevsSet = new Set();
        const activeTestersSet = new Set();
        activeStories.forEach(s => {
            if (s.assignedTo && s.assignedTo !== "Unassigned") activeDevsSet.add(s.assignedTo);
            if (s.tester && s.tester !== "Unassigned") activeTestersSet.add(s.tester);
        });
        const freeDevs = this.getFreeStaff('dev');
        const freeTesters = this.getFreeStaff('tester');
        // UPDATED: Light backgrounds with dark text
        const staffStatsHtml = `
            <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                <div onclick="ui.showStaffDetails('dev', 'active')" class="bg-gradient-to-br from-blue-100 to-blue-200 p-4 rounded-2xl shadow-lg text-slate-800 cursor-pointer hover:scale-105 transition-transform">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Active Developers</div>
                    <div class="text-4xl font-black mt-1">${activeDevsSet.size}</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">Click for details</div>
                </div>
                <div onclick="ui.showStaffDetails('tester', 'active')" class="bg-gradient-to-br from-green-100 to-green-200 p-4 rounded-2xl shadow-lg text-slate-800 cursor-pointer hover:scale-105 transition-transform">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Active Testers</div>
                    <div class="text-4xl font-black mt-1">${activeTestersSet.size}</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">Click for details</div>
                </div>
                <div onclick="ui.showStaffDetails('dev', 'free')" class="bg-gradient-to-br from-slate-100 to-slate-200 p-4 rounded-2xl shadow-lg text-slate-800 cursor-pointer hover:scale-105 transition-transform">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Free Developers</div>
                    <div class="text-4xl font-black mt-1">${freeDevs.length}</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">Click for details</div>
                </div>
                <div onclick="ui.showStaffDetails('tester', 'free')" class="bg-gradient-to-br from-purple-100 to-purple-200 p-4 rounded-2xl shadow-lg text-slate-800 cursor-pointer hover:scale-105 transition-transform">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Free Testers</div>
                    <div class="text-4xl font-black mt-1">${freeTesters.length}</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">Click for details</div>
                </div>
            </div>
        `;
        // ✅ NEW: PR Stats
        const prStats = this.calculatePRStats();
        const prStatsHtml = `
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <div class="bg-gradient-to-br from-indigo-100 to-indigo-200 p-4 rounded-2xl shadow-lg text-slate-800">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Total Pull Requests</div>
                    <div class="text-4xl font-black mt-1">${prStats.total}</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">
                        ${prStats.active} active · ${prStats.completed} completed · ${prStats.abandoned} abandoned
                    </div>
                </div>
                <div class="bg-gradient-to-br from-teal-100 to-teal-200 p-4 rounded-2xl shadow-lg text-slate-800">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Avg PR Cycle Time</div>
                    <div class="text-4xl font-black mt-1">${prStats.avgCycleTime.toFixed(1)}h</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">
                        Across ${prStats.completed} completed PRs
                    </div>
                </div>
                <div onclick="ui.showStalePRs()" 
                     class="bg-gradient-to-br ${prStats.stalePRs.length > 0 ? 'from-red-100 to-red-200' : 'from-slate-100 to-slate-200'} p-4 rounded-2xl shadow-lg text-slate-800 cursor-pointer hover:scale-105 transition-transform">
                    <div class="text-[10px] opacity-80 font-bold uppercase tracking-wider">Stale PRs (&gt;3 days, no approval)</div>
                    <div class="text-4xl font-black mt-1">${prStats.stalePRs.length}</div>
                    <div class="text-[10px] mt-2 bg-white/50 inline-block px-2 py-0.5 rounded">Click for details</div>
                </div>
            </div>
        `;

        const nonBacklogData = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
        const areaStateMap = {};
        const allStates = new Set();
        nonBacklogData.forEach(s => {
            const area = s.area || 'General';
            const state = s.state || 'Unknown';
            allStates.add(state);
            if (!areaStateMap[area]) areaStateMap[area] = {};
            if (!areaStateMap[area][state]) areaStateMap[area][state] = 0;
            areaStateMap[area][state]++;
        });
        const sortedStates = Array.from(allStates).sort();
        let areaStatsHtml = `
            <div class="card p-6">
                <h3 class="font-bold text-slate-700 mb-4 flex items-center gap-2">📊 Business Area Stats (By State)</h3>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm">
                        <thead><tr class="bg-gray-50 border-b">
                            <th class="text-left p-2 font-bold text-gray-600">Business Area</th>
                            ${sortedStates.map(state => `<th class="text-center p-2 font-bold text-gray-600">${escapeHtml(state)}</th>`).join('')}
                            <th class="text-center p-2 font-bold text-google-blue">Total</th>
                        </tr></thead>
                        <tbody>
        `;
        let grandTotal = 0;
        const sortedAreas = Object.keys(areaStateMap).sort();
        sortedAreas.forEach(area => {
            const statesData = areaStateMap[area];
            let rowTotal = 0;
            let rowCells = sortedStates.map(state => {
                const count = statesData[state] || 0;
                rowTotal += count;
                return `<td class="text-center p-2 border-t">${count}</td>`;
            }).join('');
            grandTotal += rowTotal;
            areaStatsHtml += `<tr class="border-b hover:bg-gray-50">
                <td class="p-2 font-medium text-slate-700">${escapeHtml(area)}</td>
                ${rowCells}
                <td class="text-center p-2 border-t font-bold text-google-blue">${rowTotal}</td>
            </tr>`;
        });
        areaStatsHtml += `
                    <tr class="bg-gray-100 font-bold">
                        <td class="p-2 text-slate-800">Grand Total</td>
                        ${sortedStates.map(state => {
                            let total = 0;
                            Object.values(areaStateMap).forEach(areaData => { total += areaData[state] || 0; });
                            return `<td class="text-center p-2">${total}</td>`;
                        }).join('')}
                        <td class="text-center p-2 text-google-blue">${grandTotal}</td>
                    </tr>
                </tbody></table></div>`;
        const activeNonBacklog = nonBacklogData.filter(s => s.state !== 'Tested' && s.state !== 'Closed');
        const branchMap = {};
        activeNonBacklog.forEach(s => {
            const branch = s.branch || 'N/A';
            branchMap[branch] = (branchMap[branch] || 0) + 1;
        });
        const sortedBranches = Object.entries(branchMap).sort((a, b) => b[1] - a[1]);
        let branchStatsHtml = `
            <div class="card p-6">
                <h3 class="font-bold text-slate-700 mb-4 flex items-center gap-2">🌿 Active Stories by Branch</h3>
                <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        `;
        sortedBranches.forEach(([branch, count]) => {
            branchStatsHtml += `
                <div class="bg-google-blue-light p-3 rounded-lg border border-google-blue/20 text-center cursor-pointer hover:bg-google-blue/20 transition" onclick="ui.showBranchModal('${encodeURIComponent(branch)}')">
                    <div class="text-xs font-bold text-google-blue truncate" title="${escapeHtml(branch)}">${escapeHtml(branch)}</div>
                    <div class="text-2xl font-black text-google-blue">${count}</div>
                </div>
            `;
        });
        branchStatsHtml += `</div><div class="mt-2 text-xs text-gray-400">Total Active Stories: ${activeNonBacklog.length}</div></div>`;

        const customerMap = {};
        activeNonBacklog.forEach(s => {
            const customer = s.customer || 'General';
            customerMap[customer] = (customerMap[customer] || 0) + 1;
        });
        const sortedCustomers = Object.entries(customerMap).sort((a, b) => b[1] - a[1]);
        let customerStatsHtml = `
            <div class="card p-6">
                <h3 class="font-bold text-slate-700 mb-4 flex items-center gap-2">👥 Active Stories by Customer</h3>
                <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        `;
        sortedCustomers.forEach(([customer, count]) => {
            customerStatsHtml += `
                <div class="bg-google-green-light p-3 rounded-lg border border-google-green/20 text-center cursor-pointer hover:bg-google-green/20 transition" onclick="ui.showCustomerModal('${encodeURIComponent(customer)}')">
                    <div class="text-xs font-bold text-google-green truncate" title="${escapeHtml(customer)}">${escapeHtml(customer)}</div>
                    <div class="text-2xl font-black text-google-green">${count}</div>
                </div>
            `;
        });
        customerStatsHtml += `</div><div class="mt-2 text-xs text-gray-400">Total Active Stories: ${activeNonBacklog.length}</div></div>`;

        const regularCurrent = currentData.filter(isRegularStory);
        const allStoriesForRoadmap = [...regularCurrent, ...db.backlogStories];
        const roadmapHtml = this.renderClientRoadmap(allStoriesForRoadmap);

        container.innerHTML = `
            ${staffStatsHtml}
            ${prStatsHtml}
            ${areaStatsHtml}
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
                ${branchStatsHtml}
                ${customerStatsHtml}
            </div>
            <div class="mt-6">${roadmapHtml}</div>
        `;
    },
    renderClientRoadmap(stories = []) {
        const today = new Date();
        const twoMonthsLater = new Date();
        twoMonthsLater.setMonth(twoMonthsLater.getMonth() + CONFIG.BACKLOG_MONTHS);
        const safeStories = stories.map(s => {
            if (s.expectedRelease && typeof s.expectedRelease === 'string') {
                s.expectedRelease = new Date(s.expectedRelease);
            }
            return s;
        });
        const upcomingDeliveries = safeStories.filter(s => {
            if (!s.expectedRelease || !(s.expectedRelease instanceof Date)) return false;
            const isNotDone = s.state !== 'Tested' && s.state !== 'Closed';
            const isWithinRange = s.expectedRelease >= today && s.expectedRelease <= twoMonthsLater;
            return isNotDone && isWithinRange;
        });
        upcomingDeliveries.sort((a, b) => a.expectedRelease - b.expectedRelease);
        let html = `
            <div class="card p-6">
                <h3 class="font-bold text-google-blue mb-4 flex items-center gap-2">
                    🚀 Client Delivery Roadmap (Next ${CONFIG.BACKLOG_MONTHS} Months)
                    <span class="text-xs font-normal text-gray-400 ml-2">(${upcomingDeliveries.length} items)</span>
                </h3>
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        `;
        if (upcomingDeliveries.length === 0) {
            html += `<div class="col-span-full text-center py-8 text-gray-400">No client deliveries expected in the next ${CONFIG.BACKLOG_MONTHS} months.</div>`;
        } else {
            html += upcomingDeliveries.map(s => {
                const diffTime = Math.abs(s.expectedRelease - today);
                const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                let urgencyClass = "border-google-blue/30 bg-white";
                if (diffDays <= 7) urgencyClass = "border-google-yellow bg-google-yellow-light";
                if (diffDays <= 3) urgencyClass = "border-google-red bg-google-red-light";
                const isBacklog = isBacklogStory(s) ? '📋 ' : '';
                return `
                    <div class="card p-4 border-2 ${urgencyClass} ${isBacklogStory(s) ? 'border-dashed' : ''}">
                        <div class="flex justify-between items-start mb-2">
                            <span class="text-[10px] font-bold text-google-blue bg-google-blue-light px-2 py-0.5 rounded">In ${diffDays} Days</span>
                            <div class="flex items-center gap-2">
                                <span class="text-[10px] font-bold text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">P${escapeHtml(s.priority || '?')}</span>
                                <span class="text-[10px] text-gray-400">#${s.id}</span>
                            </div>
                        </div>
                        <div class="text-sm font-bold text-slate-800 truncate" title="${escapeHtml(s.title)}">${isBacklog}${escapeHtml(s.title)}</div>
                        <div class="text-[11px] text-gray-500 mt-1">Area: ${escapeHtml(s.area)}</div>
                        ${isBacklogStory(s) ? '<div class="text-[10px] text-purple-600 font-bold mt-1">📋 Backlog</div>' : ''}
                        <div class="mt-3 flex justify-between items-center">
                            <div class="text-[10px] font-bold uppercase text-gray-400">Release:</div>
                            <div class="text-xs font-bold text-slate-700">${s.expectedRelease.toLocaleDateString('en-GB')}</div>
                        </div>
                        <div class="mt-2 h-1 w-full bg-gray-100 rounded-full overflow-hidden">
                            <div class="h-full ${isBacklogStory(s) ? 'bg-purple-400' : 'bg-google-blue'}" style="width: ${s.state === 'Resolved' ? '80%' : '40%'}"></div>
                        </div>
                    </div>
                `;
            }).join('');
        }
        html += `</div></div>`;
        return html;
    },
    getFreeStaff(role) {
        const allStories = currentData.filter(s => !isBacklogStory(s));
        const allStaff = new Set();
        allStories.forEach(s => {
            if (role === 'dev' && s.assignedTo && s.assignedTo !== "Unassigned") allStaff.add(s.assignedTo);
            else if (role === 'tester' && s.tester && s.tester !== "Unassigned") allStaff.add(s.tester);
        });
        const busyStaff = new Set();
        allStories.forEach(s => {
            const activeTasks = (s.tasks || []).filter(t =>
                t['State'] !== 'To Be Reviewed' && t['State'] !== 'Closed' &&
                parseFloat(t['Original Estimation'] || 0) > 0
            );
            activeTasks.forEach(t => {
                const worker = (t['Activity'] === 'Testing') ? s.tester : s.assignedTo;
                if (worker && worker !== "Unassigned") busyStaff.add(worker);
            });
        });
        allStories.forEach(s => {
            if (s.type === 'Support log' && s.state !== 'Tested' && s.state !== 'Closed') {
                if (role === 'dev' && s.assignedTo && s.assignedTo !== "Unassigned") busyStaff.add(s.assignedTo);
                if (role === 'tester' && s.tester && s.tester !== "Unassigned") busyStaff.add(s.tester);
            }
        });
        allStories.forEach(s => {
            if (s.bugs && s.bugs.length > 0) {
                s.bugs.forEach(bug => {
                    if (['New', 'Active'].includes(bug['State'])) {
                        const worker = bug['Assigned To'];
                        if (worker && worker !== "Unassigned") busyStaff.add(worker);
                    }
                });
            }
        });
        return Array.from(allStaff).filter(name => !busyStaff.has(name));
    },
    showStaffModal(title, list, showStoryCount = true) {
        const modal = document.getElementById('story-modal');
        const titleEl = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        titleEl.innerText = title;
        if (!list || list.length === 0) {
            body.innerHTML = `<div class="text-center py-10 text-gray-400">لا يوجد موظفون في هذه الفئة.</div>`;
        } else {
            let html = `<div class="space-y-3">`;
            const regularNonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
            list.forEach(name => {
                if (showStoryCount) {
                    let count = 0;
                    if (title.includes('Developers')) {
                        count = regularNonBacklog.filter(s => s.assignedTo === name && s.state !== 'Tested' && s.state !== 'Closed').length;
                    } else if (title.includes('Testers')) {
                        count = regularNonBacklog.filter(s => s.tester === name && s.state !== 'Tested' && s.state !== 'Closed').length;
                    }
                    html += `
                        <div class="flex justify-between items-center bg-slate-50 p-3 rounded-xl border border-slate-100">
                            <span class="font-bold text-slate-700">${escapeHtml(name)}</span>
                            <span class="bg-google-blue-light text-google-blue px-3 py-1 rounded-full text-xs font-bold">${count} Stories</span>
                        </div>
                    `;
                } else {
                    html += `
                        <div class="flex justify-between items-center bg-slate-50 p-3 rounded-xl border border-slate-100">
                            <span class="font-bold text-slate-700">${escapeHtml(name)}</span>
                            <span class="bg-google-green-light text-google-green px-3 py-1 rounded-full text-xs font-bold">Free</span>
                        </div>
                    `;
                }
            });
            html += `</div>`;
            body.innerHTML = html;
        }
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    },
    showStaffDetails(role, type) {
        const regularNonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
        if (type === 'active') {
            const set = new Set();
            const activeStories = regularNonBacklog.filter(s => s.state !== 'Tested' && s.state !== 'Closed');
            activeStories.forEach(s => {
                if (role === 'dev' && s.assignedTo && s.assignedTo !== "Unassigned") set.add(s.assignedTo);
                else if (role === 'tester' && s.tester && s.tester !== "Unassigned") set.add(s.tester);
            });
            const list = Array.from(set).sort();
            const title = role === 'dev' ? '👨‍💻 Active Developers' : '🧪 Active Testers';
            this.showStaffModal(title, list, true);
        } else {
            const list = role === 'dev' ? this.getFreeStaff('dev') : this.getFreeStaff('tester');
            const title = role === 'dev' ? '🟢 Free Developers' : '🟣 Free Testers';
            this.showStaffModal(title, list, false);
        }
    },
    renderKanban() {
        const container = document.getElementById('kanban-container');
        const filterSelect = document.getElementById('kanban-ba-filter');
        const searchInput = document.getElementById('kanban-search-input');
        const tagSearchInput = document.getElementById('kanban-tag-search-input');

        const searchTerm = searchInput ? searchInput.value.toLowerCase() : "";
        const tagSearchTerm = tagSearchInput ? tagSearchInput.value.toLowerCase() : "";

        const matchesSearch = (s) => {
            if (!searchTerm) return true;
            return (s.title && s.title.toLowerCase().includes(searchTerm)) ||
                (s.id && s.id.toString().includes(searchTerm)) ||
                (s.assignedTo && s.assignedTo.toLowerCase().includes(searchTerm)) ||
                (s.tester && s.tester.toLowerCase().includes(searchTerm)) ||
                (s.area && s.area.toLowerCase().includes(searchTerm));
        };
        const matchesTag = (s) => {
            if (!tagSearchTerm) return true;
            const allTags = [...(s.tags || []), ...(s.customTags || [])];
            return allTags.some(t => t.toLowerCase().includes(tagSearchTerm));
        };

        const allStoriesForAreas = [...currentData.filter(s => !isBacklogStory(s) && isRegularStory(s)), ...db.backlogStories];
        if (allStoriesForAreas.length === 0) {
            container.innerHTML = `<div class="text-center py-20 text-gray-400 col-span-full">لا توجد قصص لعرضها.</div>`;
            return;
        }

        const areas = [...new Set(allStoriesForAreas.map(s => s.area || "General"))].sort();
        const currentSelected = Array.from(filterSelect.selectedOptions).map(opt => opt.value);
        filterSelect.multiple = true;
        filterSelect.size = Math.min(areas.length, 5);
        filterSelect.innerHTML = areas.map(a => {
            const selected = currentSelected.includes(a) ? 'selected' : '';
            return `<option value="${escapeHtml(a)}" ${selected}>${escapeHtml(a)}</option>`;
        }).join('');
        filterSelect.onchange = () => { this.renderKanban(); };

        let selectedAreas = Array.from(filterSelect.selectedOptions).map(opt => opt.value);
        if (selectedAreas.length === 0) selectedAreas = areas;

        const filteredRegular = currentData
            .filter(s => !isBacklogStory(s) && isRegularStory(s) && selectedAreas.includes(s.area || "General"))
            .filter(s => matchesSearch(s) && matchesTag(s))
            .sort((a, b) => (a.priority || 999) - (b.priority || 999));

        const filteredBacklog = db.backlogStories
            .filter(s => isRegularStory(s) && selectedAreas.includes(s.area || "General"))
            .filter(s => matchesSearch(s) && matchesTag(s))
            .sort((a, b) => (a.priority || 999) - (b.priority || 999));

        const states = ["Active", "Active - With Bugs", "Resolved", "Tested", "On-Hold"];

        let html = '';
        html += `
            <div class="flex flex-nowrap gap-4 overflow-x-auto pb-4">
                <div class="kanban-column bg-purple-50 border-purple-200">
                    <div class="kanban-column-header">
                        <span>Backlog</span>
                        <span class="bg-purple-200 text-purple-800 text-xs px-2 py-0.5 rounded-full">${filteredBacklog.length}</span>
                    </div>
                    <div class="space-y-3 overflow-y-auto">
                        ${filteredBacklog.map(s => createStoryCard(s, { mode: 'backlog', showTagDropdown: true, showCommentsButton: false })).join('')}
                        ${filteredBacklog.length === 0 ? '<div class="text-center py-10 text-gray-300 text-sm italic">No backlog items</div>' : ''}
                    </div>
                </div>
        `;
        html += states.map(state => {
            const storiesInState = filteredRegular.filter(s => s.state === state);
            return `
                <div class="kanban-column">
                    <div class="kanban-column-header">
                        <span>${escapeHtml(state)}</span>
                        <span class="bg-gray-200 text-gray-700 text-xs px-2 py-0.5 rounded-full">${storiesInState.length}</span>
                    </div>
                    <div class="space-y-3 overflow-y-auto">
                        ${storiesInState.map(s => createStoryCard(s, { mode: 'regular', showTagDropdown: true })).join('')}
                        ${storiesInState.length === 0 ? '<div class="text-center py-10 text-gray-300 text-sm italic">Empty column</div>' : ''}
                    </div>
                </div>
            `;
        }).join('');
        html += `</div>`;
        container.innerHTML = html;

        const allSelected = selectedAreas.length === areas.length;
        timelineManager.renderAreaSummary(
            [...filteredRegular, ...filteredBacklog],
            allSelected ? [] : selectedAreas
        );
    },
    generateWeeklyReport() {
        const filterSelect = document.getElementById('kanban-ba-filter');
        if (!filterSelect) return;
        const selectedOptions = Array.from(filterSelect.selectedOptions);
        let selectedAreas = selectedOptions.map(opt => opt.value);
        const allAreas = [...new Set([
            ...currentData.filter(s => !isBacklogStory(s) && isRegularStory(s)).map(s => s.area || "General"),
            ...db.backlogStories.map(s => s.area || "General")
        ])];
        if (selectedAreas.length === 0) selectedAreas = allAreas;
        const reportData = {};
        const targetStates = ['Active', 'Active - With Bugs', 'Resolved', 'On-Hold'];
        const fifteenDaysAgo = new Date();
        fifteenDaysAgo.setDate(fifteenDaysAgo.getDate() - 15);
        selectedAreas.forEach(area => {
            const areaData = { states: {}, backlog: [], tested: [], comments: [] };
            targetStates.forEach(state => {
                areaData.states[state] = currentData.filter(s =>
                    !isBacklogStory(s) && isRegularStory(s) && (s.area || "General") === area && s.state === state
                );
            });
            areaData.backlog = db.backlogStories.filter(s => (s.area || "General") === area && isRegularStory(s));
            areaData.tested = currentData.filter(s =>
                !isBacklogStory(s) && isRegularStory(s) && (s.area || "General") === area &&
                s.state === 'Tested' && s.changedDate && new Date(s.changedDate) >= fifteenDaysAgo
            );
            areaData.comments = db.areaComments.filter(c => c.area === area);
            reportData[area] = areaData;
        });
        this.showWeeklyReportModal(reportData);
    },
    showWeeklyReportModal(reportData) {
        let modal = document.getElementById('weekly-report-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'weekly-report-modal';
            modal.className = 'fixed inset-0 bg-black/50 flex items-center justify-center z-[2000] p-4';
            modal.innerHTML = `
                <div class="bg-white rounded-2xl shadow-2xl max-w-7xl w-full max-h-[90vh] flex flex-col relative" style="direction: rtl;">
                    <div class="flex justify-between items-center p-4 border-b sticky top-0 bg-white z-10 rounded-t-2xl">
                        <h3 class="text-xl font-bold text-slate-800">📋 التقرير الأسبوعي</h3>
                        <div class="flex gap-2">
                            <button onclick="window.print()" class="btn btn-primary">🖨️ طباعة</button>
                            <button onclick="document.getElementById('weekly-report-modal').style.display='none'" class="text-slate-500 hover:text-google-red text-2xl font-bold leading-none">&times;</button>
                        </div>
                    </div>
                    <div class="p-6 overflow-y-auto" id="weekly-report-content"></div>
                </div>
            `;
            document.body.appendChild(modal);
            const style = document.createElement('style');
            style.textContent = `
                @media print {
                    body * { visibility: hidden; }
                    #weekly-report-modal, #weekly-report-modal * { visibility: visible; }
                    #weekly-report-modal {
                        position: absolute;
                        left: 0;
                        top: 0;
                        width: 100%;
                        background: white;
                        margin: 0;
                        padding: 15px;
                        box-shadow: none;
                        border-radius: 0;
                        max-height: none;
                        overflow: visible;
                        direction: rtl;
                    }
                    #weekly-report-modal .sticky, #weekly-report-modal .border-b { position: relative; top: auto; }
                    #weekly-report-modal .p-6 { padding: 10px; }
                    #weekly-report-modal button { display: none !important; }
                    .page-break-after { page-break-after: always; }
                    .report-story-card { border: 1px solid #e2e8f0; padding: 4px 8px; margin-bottom: 4px; border-radius: 4px; font-size: 10px !important; }
                    .report-story-card .title { font-size: 10px !important; font-weight: bold; }
                    .report-tag { display: inline-block; padding: 0 4px; margin: 1px; font-size: 8px; border-radius: 2px; background: #f1f5f9; border: 1px solid #cbd5e1; }
                    .report-custom-tag { background: #f3e8ff; border-color: #a78bfa; }
                    .report-comment { background: #f0f4ff; padding: 2px 6px; border-radius: 3px; border-right: 2px solid #6366f1; margin-top: 2px; font-size: 9px; }
                    .state-column { border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px; background: #f8fafc; }
                    .state-column h4 { font-size: 11px; font-weight: bold; margin-bottom: 4px; }
                }
            `;
            modal.querySelector('.bg-white').appendChild(style);
        }
        const content = document.getElementById('weekly-report-content');
        let html = '';
        const now = new Date();
        const dateStr = now.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
        html += `<div class="text-center mb-6 border-b pb-4">
            <h1 class="text-2xl font-bold text-slate-800">تقرير الحالة الأسبوعي</h1>
            <p class="text-sm text-gray-500">تاريخ التقرير: ${escapeHtml(dateStr)}</p>
        </div>`;
        const truncateTitle = (title) => {
            if (!title) return '';
            const words = title.split(' ');
            if (words.length <= 6) return title;
            return words.slice(0, 6).join(' ') + ' ...';
        };
        for (const area in reportData) {
            const data = reportData[area];
            const { states, backlog, tested, comments } = data;
            html += `<div class="mb-12 page-break-after">`;
            html += `<h2 class="text-xl font-bold text-google-blue border-b-2 border-google-blue/30 pb-2 mb-4">📍 ${escapeHtml(area)}</h2>`;

            if (comments && comments.length > 0) {
                html += `<div class="mb-6 p-4 bg-google-yellow-light rounded-lg border border-google-yellow/30">`;
                html += `<h3 class="font-bold text-amber-700 text-sm flex items-center gap-2 mb-3">💬 تعليقات عامة على المنطقة</h3>`;
                html += `<div class="space-y-2">`;
                comments.forEach(c => {
                    html += `
                        <div class="bg-white p-2 rounded border border-amber-100 flex justify-between items-start gap-2">
                            <span class="text-sm text-slate-700" style="direction: rtl; text-align: right;">${escapeHtml(c.text)}</span>
                            <span class="text-[10px] text-gray-400 whitespace-nowrap">${escapeHtml(c.timestamp)}</span>
                        </div>
                    `;
                });
                html += `</div></div>`;
            } else {
                html += `<div class="text-gray-400 text-sm italic mb-4">لا توجد تعليقات عامة على هذه المنطقة.</div>`;
            }

            html += `<div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">`;
            const stateOrder = ['Active', 'Active - With Bugs', 'Resolved', 'On-Hold'];
            stateOrder.forEach(state => {
                const stories = states[state] || [];
                html += `<div class="state-column bg-gray-50 rounded-lg border border-gray-200 p-3">`;
                html += `<h4 class="font-bold text-sm text-slate-700 border-b pb-1 mb-2">${escapeHtml(state)} (${stories.length})</h4>`;
                if (stories.length === 0) {
                    html += `<div class="text-gray-400 text-[10px] italic">لا توجد</div>`;
                } else {
                    stories.forEach(s => {
                        const lastComment = getStandupComments(s.id).length > 0 ? getStandupComments(s.id)[getStandupComments(s.id).length - 1] : null;
                        const azureTags = s.tags || [];
                        const customTags = s.customTags || [];
                        const allTags = [...new Set([...azureTags, ...customTags])];
                        html += `<div class="report-story-card bg-white rounded border border-gray-100 p-2 mb-2 shadow-sm">`;
                        html += `<div class="flex justify-between items-start gap-2">`;
                        html += `<span class="font-mono text-[9px] text-gray-400">#${s.id}</span>`;
                        html += `<span class="title text-xs font-bold text-slate-800 flex-1">${escapeHtml(truncateTitle(s.title))}</span>`;
                        html += `</div>`;
                        if (allTags.length > 0) {
                            html += `<div class="flex flex-wrap gap-1 mt-1">`;
                            allTags.forEach(tag => {
                                const isCustom = customTags.includes(tag);
                                html += `<span class="report-tag px-1.5 py-0.5 text-[8px] font-bold rounded ${isCustom ? 'bg-purple-100 text-purple-700 border border-purple-300 report-custom-tag' : 'bg-gray-100 text-gray-600 border border-gray-200'}">${escapeHtml(tag)}${isCustom ? ' ★' : ''}</span>`;
                            });
                            html += `</div>`;
                        }
                        if (lastComment) {
                            html += `<div class="report-comment text-[9px] text-slate-600 mt-1">`;
                            html += `<span class="font-bold text-google-blue">اخر ستاندب:</span> `;
                            html += `<span>"${escapeHtml(lastComment.text)}"</span>`;
                            html += `<span class="text-[8px] text-gray-400 mr-1">(${escapeHtml(lastComment.date)})</span>`;
                            html += `</div>`;
                        }
                        html += `</div>`;
                    });
                }
                html += `</div>`;
            });
            html += `</div>`;

            if (backlog.length > 0) {
                const sortedBacklog = [...backlog].sort((a, b) => (a.priority || 999) - (b.priority || 999));
                const top5 = sortedBacklog.slice(0, 5);
                const withoutPriority = sortedBacklog.filter(s => s.priority === 999 || s.priority === undefined || s.priority === null);
                html += `<div class="mt-4 p-3 bg-purple-50 rounded-lg border border-purple-200">`;
                html += `<h3 class="font-bold text-purple-700 text-sm">📋 الباك لوج (${backlog.length})</h3>`;
                html += `<div class="flex flex-wrap gap-3 mt-2">`;
                top5.forEach(s => {
                    html += `<div class="bg-white px-3 py-1 rounded-full border border-purple-100 text-xs flex items-center gap-2 shadow-sm">`;
                    html += `<span class="font-mono text-gray-400">#${s.id}</span>`;
                    html += `<span class="font-medium text-slate-700">${escapeHtml(truncateTitle(s.title))}</span>`;
                    html += `<span class="bg-gray-200 text-gray-700 px-1.5 py-0.5 rounded text-[9px] font-bold">P${escapeHtml(s.priority)}</span>`;
                    html += `</div>`;
                });
                if (top5.length < backlog.length) html += `<span class="text-xs text-gray-400">... وغيرها</span>`;
                if (withoutPriority.length > 0) html += `<div class="w-full text-xs text-google-red mt-1">⚠️ يوجد ${withoutPriority.length} قصة بدون أولوية (Priority = 999)</div>`;
                html += `</div></div>`;
            } else {
                html += `<div class="text-gray-400 text-sm italic mt-2">لا يوجد باك لوج في هذه المنطقة.</div>`;
            }

            if (tested.length > 0) {
                html += `<div class="mt-4 p-3 bg-google-green-light rounded-lg border border-google-green/30">`;
                html += `<h3 class="font-bold text-google-green text-sm">✅ تم تسليمها (آخر 15 يوم) (${tested.length})</h3>`;
                html += `<div class="flex flex-wrap gap-2 mt-2">`;
                tested.forEach(s => {
                    html += `<span class="bg-white text-google-green px-2 py-0.5 rounded-full border border-google-green/20 text-xs font-mono">#${s.id}</span>`;
                });
                html += `</div></div>`;
            } else {
                html += `<div class="text-gray-400 text-sm italic mt-2">لا توجد قصص مسلمة في آخر 15 يوم.</div>`;
            }

            html += `</div>`;
        }
        content.innerHTML = html;
        modal.style.display = 'flex';
    },
    renderDelivery() {
        const container = document.getElementById('delivery-grid');
        const searchTerm = document.getElementById('search-delivery-input')?.value.toLowerCase() || "";
        const nonBacklog = currentData.filter(s => !isBacklogStory(s));
        const regularStories = nonBacklog.filter(s => isRegularStory(s));
        const allTested = regularStories.filter(s => s.state === 'Tested' || s.state === 'Closed');
        const pendingStories = allTested.filter(s => {
            const isPending = !db.deliveryLogs.some(l => l.storyId === s.id.toString());
            const matchesSearch = s.title.toLowerCase().includes(searchTerm) || s.id.toString().includes(searchTerm) || (s.area && s.area.toLowerCase().includes(searchTerm));
            return isPending && matchesSearch;
        });
        const completedStories = db.deliveryLogs.map(log => {
            const story = regularStories.find(s => s.id.toString() === log.storyId.toString());
            return { ...story, logData: log, title: story ? story.title : "Story not in current CSV", area: story ? story.area : "N/A" };
        }).filter(s => {
            if (!s.id) return false;
            const matchesSearch = s.title.toLowerCase().includes(searchTerm) || s.logData.storyId.toString().includes(searchTerm) || s.logData.to.toLowerCase().includes(searchTerm) || (s.area && s.area.toLowerCase().includes(searchTerm));
            return matchesSearch;
        }).reverse();

        deliveryHelper.renderQuickBar(pendingStories);

        const prefixOptionsHtml = deliveryHelper.DEFAULT_PREFIXES
            .map(p => `<option value="${escapeHtml(p.value)}" ${p.value === deliveryHelper.defaultPrefix ? 'selected' : ''}>${escapeHtml(p.label)}</option>`)
            .join('');
        const channelOptionsHtml = deliveryHelper.DEFAULT_CHANNELS
            .map(c => `<option value="${escapeHtml(c.value)}" ${c.value === deliveryHelper.defaultChannel ? 'selected' : ''}>${escapeHtml(c.label)}</option>`)
            .join('');

        const createCardHtml = (s, isLogged) => {
            const tags = [...new Set([...(s.tags || []), ...(s.customTags || [])])];
            const tagsHtml = tags.length > 0 ? `
                <div class="flex flex-wrap gap-1 mb-2">
                    ${tags.map(tag => `
                        <span class="px-1.5 py-0.5 rounded text-[8px] font-bold uppercase tracking-tighter ${(s.customTags || []).includes(tag) ? 'bg-purple-200 text-purple-700 border border-purple-300' : 'bg-slate-100 text-slate-500 border border-slate-200'}">
                            ${escapeHtml(tag.trim())}
                        </span>
                    `).join('')}
                </div>
            ` : '';
            const isAdmin = currentUser && currentUser.role === 'admin';
            const isSelected = !isLogged && deliveryHelper.selectedStoryIds.has(String(s.id));
            const isActiveCard = !isLogged && !isSelected && String(deliveryHelper.activeStoryId) === String(s.id);

            return `
                <div data-story-id="${escapeHtml(s.id)}" ${!isLogged && isAdmin ? `onclick="deliveryHelper.setActiveStory('${escapeHtml(s.id)}')"` : ''} class="card p-4 border-2 transition-all flex flex-col ${isLogged ? 'border-gray-200 shadow-none' : `delivery-pending-card shadow-sm cursor-pointer ${isSelected ? 'border-google-green bg-google-green-light/20 ring-2 ring-google-green/30' : `border-google-blue/30 hover:border-google-blue ${isActiveCard ? 'ring-2 ring-google-blue/40' : ''}`}`}">
                    ${tagsHtml}
                    <div class="flex justify-between items-center mb-2 gap-2">
                        <span class="text-[10px] font-mono text-gray-400">#${isLogged ? s.logData.storyId : s.id}</span>
                        ${!isLogged && isAdmin ? `
                            <label onclick="event.stopPropagation()" class="inline-flex items-center gap-1 cursor-pointer select-none text-[10px] font-bold ${isSelected ? 'text-google-green' : 'text-gray-400 hover:text-google-blue'}" title="تحديد للتسليم الجماعي">
                                <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="deliveryHelper.toggleSelectStory('${escapeHtml(s.id)}', event)" class="w-4 h-4 accent-google-green cursor-pointer">
                                <span>تحديد</span>
                            </label>
                        ` : ''}
                    </div>
                    <div class="font-bold text-slate-800 mb-4 leading-snug">${escapeHtml(s.title)}</div>
                    <span class="text-xs font-bold ${isLogged ? 'text-google-green' : 'text-google-blue italic'}">${isLogged ? '✓ تم التسليم' : '*Tested*'}</span>
                    <div class="text-[10px] text-gray-500 mb-2 italic">Area: ${escapeHtml(s.area || "General")}</div>
                    ${isLogged ? `
                        <div class="relative group mt-2" dir="rtl">
                            <div class="text-xs bg-google-green-light text-google-green p-3 pr-12 rounded-lg border border-google-green/30 min-h-[60px] leading-relaxed">
                                <b>المستلم:</b> ${escapeHtml(s.logData.to)}<br>
                                <b>التاريخ:</b> ${escapeHtml(s.logData.date)}
                            </div>
                            ${currentUser && currentUser.role === 'admin' ? `
                                <button onclick="ui.editDelivery('${s.logData.storyId}')" class="absolute top-2 left-2 bg-white border border-google-green/30 shadow-sm text-gray-500 hover:text-google-blue hover:border-google-blue rounded-md p-1.5 text-[10px] transition-all z-10 flex items-center gap-1">
                                    <span>✏️</span>
                                    <span class="text-[9px] font-bold">تعديل</span>
                                </button>
                            ` : ''}
                        </div>
                    ` : (currentUser && currentUser.role === 'admin' ? `
                        <div class="mt-auto space-y-2 pt-2 border-t border-gray-100" dir="rtl">
                            <div class="grid grid-cols-2 gap-1.5">
                                <select id="prefix-${s.id}" onchange="deliveryHelper.onBuilderChange('${s.id}', 'prefix')" class="form-input form-input-sm text-[11px] py-1 px-1.5 bg-gray-50">
                                    ${prefixOptionsHtml}
                                </select>
                                <select id="channel-${s.id}" onchange="deliveryHelper.onBuilderChange('${s.id}', 'channel')" class="form-input form-input-sm text-[11px] py-1 px-1.5 bg-gray-50">
                                    ${channelOptionsHtml}
                                </select>
                            </div>
                            <input id="recipient-${s.id}" list="delivery-recipients-datalist" oninput="deliveryHelper.onBuilderChange('${s.id}', 'recipient')" onfocus="deliveryHelper.setActiveStory('${s.id}')" onkeydown="deliveryHelper.handleKeydown(event, '${s.id}')" placeholder="اسم المستلم أو الجروب..." class="form-input form-input-sm text-xs">
                            <div class="flex gap-1.5">
                                <input id="to-${s.id}" onfocus="deliveryHelper.setActiveStory('${s.id}')" onkeydown="deliveryHelper.handleKeydown(event, '${s.id}')" placeholder="النص النهائي..." class="form-input form-input-sm flex-1 text-xs bg-google-blue-light/30 border-google-blue/30">
                                <button type="button" onclick="deliveryHelper.applyLast('${s.id}')" title="نفس آخر تسليم" class="btn btn-outline px-2 py-1 text-xs">↺</button>
                                <button type="button" onclick="ui.markDelivered('${s.id}')" class="btn btn-primary px-3 py-1 text-xs">تأكيد</button>
                            </div>
                        </div>
                    ` : `<div class="text-xs text-gray-400 italic mt-auto">بانتظار تأكيد التسليم من الأدمن</div>`)}
                </div>
            `;
        };

        if (pendingStories.length === 0 && completedStories.length === 0) {
            container.innerHTML = `<div class="col-span-full text-center py-10 text-gray-400">${searchTerm ? 'لا توجد نتائج تطابق بحثك في قسم التسليم.' : 'لا توجد عناصر حالياً.'}</div>`;
            return;
        }

        const isAdmin = currentUser && currentUser.role === 'admin';
        const visiblePendingIdsJson = JSON.stringify(pendingStories.map(s => String(s.id))).replace(/"/g, '&quot;');
        let html = `
            <div class="col-span-full mb-4 flex flex-wrap items-center justify-between gap-2">
                <h3 class="text-lg font-bold text-google-blue flex items-center gap-2">📦 بانتظار التسليم (${pendingStories.length})</h3>
                ${isAdmin && pendingStories.length > 0 ? `
                    <div class="flex items-center gap-2 text-xs" dir="rtl">
                        <button type="button" onclick="deliveryHelper.selectAllVisible(${visiblePendingIdsJson})" class="btn btn-outline px-3 py-1 text-xs text-google-blue border-google-blue/40 hover:bg-google-blue-light">
                            ☑️ تحديد الكل (${pendingStories.length})
                        </button>
                        ${deliveryHelper.selectedStoryIds.size > 0 ? `
                            <button type="button" onclick="deliveryHelper.clearSelection()" class="btn btn-outline px-3 py-1 text-xs text-google-red border-google-red/30 hover:bg-google-red-light">
                                إلغاء التحديد (${deliveryHelper.selectedStoryIds.size})
                            </button>
                        ` : ''}
                    </div>
                ` : ''}
            </div>
            ${pendingStories.map(s => createCardHtml(s, false)).join('') || '<div class="col-span-full text-center text-gray-400 py-4">لا توجد نتائج</div>'}
            <div class="col-span-full my-8 border-t-2 border-dashed border-gray-200"></div>
            <div class="col-span-full mb-4"><h3 class="text-lg font-bold text-gray-500 flex items-center gap-2">✅ تم التسليم مؤخراً (${completedStories.length})</h3></div>
            ${completedStories.map(s => createCardHtml(s, true)).join('') || '<div class="col-span-full text-center text-gray-400 py-4">لا توجد نتائج</div>'}
        `;
        container.innerHTML = html;
    },
    async markDeliveredBulk() {
        if (currentUser.role !== 'admin') return ui.showToast("عذراً، لا تملك صلاحية تنفيذ هذا الإجراء.", "error");
        const ids = Array.from(deliveryHelper.selectedStoryIds);
        if (ids.length === 0) return ui.showToast("اختر كارت واحد على الأقل للتسليم الجماعي", "error");

        const bulkInput = document.getElementById('delivery-bulk-comment');
        const to = (bulkInput?.value || deliveryHelper.bulkComment || '').trim();
        if (!to) return ui.showToast("اكتب كومنت التسليم أو اختر مستلم من المساعد السريع", "error");

        // Trigger WhatsApp synchronously inside user gesture (only if recipient has phone or group name)
        const storiesForWa = ids
            .map(id => currentData.find(s => String(s.id) === String(id)) || (db.currentStories || []).find(s => String(s.id) === String(id)))
            .filter(Boolean);
        whatsappClient.triggerAfterDelivery(storiesForWa, '', to);

        deliveryHelper.setLastDeliveryText(to);
        const nowDate = new Date().toLocaleDateString();
        const nowTs = Date.now();
        let addedCount = 0;

        ids.forEach(id => {
            if (!db.deliveryLogs.some(l => String(l.storyId) === String(id))) {
                db.deliveryLogs.push({ storyId: id, to, date: nowDate, timestamp: nowTs });
                addedCount++;
            }
            if (String(deliveryHelper.activeStoryId) === String(id)) {
                deliveryHelper.activeStoryId = null;
            }
        });

        deliveryHelper.selectedStoryIds.clear();
        deliveryHelper.bulkComment = '';
        this.renderDelivery();

        const syncLocalTags = (list, targetId) => {
            const story = (list || []).find(s => String(s.id) === String(targetId));
            if (!story) return;
            if (!Array.isArray(story.tags)) story.tags = [];
            if (!story.tags.some(t => String(t).trim().toLowerCase() === 'pmd')) {
                story.tags.push('PMD');
            }
        };

        const tagResults = await Promise.all(
            ids.map(async id => ({
                id,
                result: await azureDevOps.addTagToWorkItem(id, 'PMD')
            }))
        );

        let tagOk = 0;
        let tagFailed = 0;
        tagResults.forEach(({ id, result }) => {
            if (result.ok) {
                tagOk++;
                syncLocalTags(db.currentStories, id);
                syncLocalTags(currentData, id);
            } else {
                tagFailed++;
            }
        });
        this.renderDelivery();

        try {
            await dataProcessor.saveToGitHub();
        } catch (e) {
            console.error('Failed to save bulk delivery to GitHub:', e);
            ui.showToast('تعذر حفظ التسليم الجماعي على GitHub: ' + e.message, 'error');
        }

        if (tagFailed === 0) {
            ui.showToast(`تم تسليم ${addedCount} كارت وإضافة Tag "PMD" على Azure ✅`, "success");
        } else {
            ui.showToast(`تم تسليم ${addedCount} كارت | Azure PMD: نجح ${tagOk}، فشل ${tagFailed}`, "error");
        }
    },
    async markDelivered(id) {
        if (currentUser.role !== 'admin') return ui.showToast("عذراً، لا تملك صلاحية تنفيذ هذا الإجراء.", "error");
        const finalInput = document.getElementById(`to-${id}`);
        const recipientInput = document.getElementById(`recipient-${id}`);
        let to = (finalInput?.value || '').trim();
        if (!to && recipientInput && recipientInput.value.trim()) {
            deliveryHelper.onBuilderChange(id, 'recipient');
            to = (finalInput?.value || '').trim();
        }
        if (!to) return ui.showToast("اكتب المستلم أو اختره من المساعد السريع", "error");

        // Trigger WhatsApp synchronously inside user gesture (only if recipient has phone or group name)
        const storyForWa = currentData.find(s => String(s.id) === String(id))
            || (db.currentStories || []).find(s => String(s.id) === String(id))
            || { id, title: '', area: '' };
        whatsappClient.triggerAfterDelivery([storyForWa], recipientInput?.value || '', to);

        deliveryHelper.setLastDeliveryText(to);
        if (!db.deliveryLogs.some(l => String(l.storyId) === String(id))) {
            db.deliveryLogs.push({ storyId: id, to, date: new Date().toLocaleDateString(), timestamp: Date.now() });
        }
        if (String(deliveryHelper.activeStoryId) === String(id)) {
            deliveryHelper.activeStoryId = null;
        }
        this.renderDelivery();

        const tagResult = await azureDevOps.addTagToWorkItem(id, 'PMD');
        if (tagResult.ok) {
            const syncLocalTags = (list) => {
                const story = (list || []).find(s => String(s.id) === String(id));
                if (!story) return;
                if (!Array.isArray(story.tags)) story.tags = [];
                if (!story.tags.some(t => String(t).trim().toLowerCase() === 'pmd')) {
                    story.tags.push('PMD');
                }
            };
            syncLocalTags(db.currentStories);
            syncLocalTags(currentData);
            this.renderDelivery();
        }

        try {
            await dataProcessor.saveToGitHub();
        } catch (e) {
            console.error('Failed to save delivery to GitHub:', e);
            ui.showToast('تعذر حفظ التسليم على GitHub: ' + e.message, 'error');
        }

        if (tagResult.ok) {
            ui.showToast(
                tagResult.alreadyExists
                    ? `تم التسليم (Tag "PMD" موجود مسبقاً على Azure)`
                    : `تم التسليم وإضافة Tag "PMD" على Azure ✅`,
                "success"
            );
        } else {
            ui.showToast(`تم حفظ التسليم، لكن تعذر إضافة Tag "PMD" على Azure: ${tagResult.error}`, "error");
        }
    },
    editDelivery(id) {
        if (currentUser.role !== 'admin') return;
        const confirmEdit = confirm("هل تريد إلغاء التسليم الحالي وتعديله؟");
        if (confirmEdit) {
            db.deliveryLogs = db.deliveryLogs.filter(log => log.storyId.toString() !== id.toString());
            dataProcessor.saveToGitHub().then(() => {
                this.renderDelivery();
                setTimeout(() => {
                    deliveryHelper.setActiveStory(id);
                    const input = document.getElementById(`to-${id}`);
                    if (input) { input.focus(); input.classList.add('ring-2', 'ring-orange-400'); }
                }, 100);
            });
        }
    },
    workloadViewMode: 'person',
    setWorkloadView(mode) {
        this.workloadViewMode = mode === 'area' ? 'area' : 'person';
        const btnPerson = document.getElementById('wl-view-person');
        const btnArea = document.getElementById('wl-view-area');
        if (btnPerson && btnArea) {
            const activeCls = 'px-3 py-1.5 rounded-lg text-xs font-bold transition-all bg-white text-google-blue shadow-sm';
            const idleCls = 'px-3 py-1.5 rounded-lg text-xs font-bold transition-all text-gray-600 hover:text-gray-800';
            btnPerson.className = this.workloadViewMode === 'person' ? activeCls : idleCls;
            btnArea.className = this.workloadViewMode === 'area' ? activeCls : idleCls;
        }
        this.renderWorkload();
    },
    setWorkloadStatusFilter(status) {
        const el = document.getElementById('wl-status-filter');
        if (!el) return;
        el.value = el.value === status ? 'all' : status;
        this.renderWorkload();
    },
    getNextWorkingDays(count) {
        const days = [];
        const d = new Date();
        d.setHours(12, 0, 0, 0);
        let guard = 0;
        while (days.length < count && guard < 60) {
            guard++;
            const dayOfWeek = d.getDay();
            const dateStr = d.toISOString().split('T')[0];
            const isWeekend = CONFIG.WEEKEND.includes(dayOfWeek);
            const isHoliday = db.holidays && db.holidays.includes(dateStr);
            if (!isWeekend && !isHoliday) {
                days.push({
                    date: new Date(d),
                    dateStr,
                    dayLabel: d.toLocaleDateString('en-US', { weekday: 'short' }),
                    shortDate: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })
                });
            }
            d.setDate(d.getDate() + 1);
        }
        return days;
    },
    countWorkingDaysUntil(targetDate, personName) {
        if (!(targetDate instanceof Date) || isNaN(targetDate)) return 0;
        const start = new Date();
        start.setHours(12, 0, 0, 0);
        const end = new Date(targetDate);
        end.setHours(12, 0, 0, 0);
        if (end <= start) return 0;
        let count = 0;
        const cur = new Date(start);
        cur.setDate(cur.getDate() + 1);
        let guard = 0;
        while (cur <= end && guard < 120) {
            guard++;
            if (dateEngine.isWorkDay(cur, personName)) count++;
            cur.setDate(cur.getDate() + 1);
        }
        return count;
    },
    formatFreeDateLabel(freeDate, workingDaysLeft) {
        if (!(freeDate instanceof Date) || isNaN(freeDate)) return 'TBD';
        const today = new Date();
        today.setHours(12, 0, 0, 0);
        const target = new Date(freeDate);
        target.setHours(12, 0, 0, 0);
        const dayStr = target.toLocaleDateString('en-US', { weekday: 'short' });
        const dateStr = target.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        if (workingDaysLeft <= 0) return `Today (${dayStr})`;
        if (workingDaysLeft === 1) return `Tomorrow (${dayStr}, ${dateStr})`;
        return `${dayStr}, ${dateStr} (${workingDaysLeft}d)`;
    },
    buildWorkloadData() {
        const nonBacklog = currentData.filter(s => !isBacklogStory(s));
        const peopleMap = new Map();
        const allAreasSet = new Set();
        const todayNoon = new Date();
        todayNoon.setHours(12, 0, 0, 0);
        const todayStr = todayNoon.toISOString().split('T')[0];
        const workHoursPerDay = CONFIG.WORKING_HOURS || 5;

        const getPerson = (name) => {
            if (!name || name === 'Unassigned') return null;
            const clean = String(name).trim();
            if (!clean || clean === 'Unassigned') return null;
            if (!peopleMap.has(clean)) {
                const vacDates = (db.vacations || [])
                    .filter(v => v.name === clean && v.date)
                    .map(v => v.date)
                    .sort();
                peopleMap.set(clean, {
                    name: clean,
                    roles: new Set(),
                    areas: new Set(),
                    activeItems: [],
                    queuedItems: [],
                    supportItems: [],
                    bugItems: [],
                    openPrCount: 0,
                    pendingReviewPrCount: 0,
                    totalEstHours: 0,
                    totalActualHours: 0,
                    totalRemainingHours: 0,
                    hasOverrun: false,
                    hasUnestimated: false,
                    vacationDates: vacDates,
                    vacationSet: new Set(vacDates),
                    onVacationToday: vacDates.includes(todayStr),
                    upcomingVacations: vacDates.filter(d => d > todayStr).slice(0, 3),
                    freeDate: null,
                    workingDaysLeft: 0,
                    status: 'free'
                });
            }
            return peopleMap.get(clean);
        };

        const seenTaskStories = new Map(); // person|storyId|role -> bool

        nonBacklog.forEach(story => {
            const area = story.area || 'General Business Area';
            allAreasSet.add(area);
            const isClosedStory = story.state === 'Tested' || story.state === 'Closed';
            const isSupport = story.type === 'Support log';
            const isRegular = story.type === 'User Story' || story.type === 'CR';
            const activePrs = (story.pullRequests || []).filter(pr => pr.status === 'active');
            const pendingReviewPrs = activePrs.filter(pr =>
                Array.isArray(pr.reviewers) && pr.reviewers.some(r => (r.vote || 0) === 0)
            );

            // Register developer & tester roles/areas even on closed stories for accurate roster
            const devPerson = getPerson(story.assignedTo);
            if (devPerson) {
                devPerson.roles.add('dev');
                devPerson.areas.add(area);
            }
            const qaPerson = getPerson(story.tester);
            if (qaPerson) {
                qaPerson.roles.add('qa');
                qaPerson.areas.add(area);
            }

            // Open bugs assigned to anyone (check even if parent story isn't closed/tested)
            (story.bugs || []).forEach(bug => {
                if (['New', 'Active'].includes(bug['State'])) {
                    const bugWorker = getPerson(bug['Assigned To']);
                    if (!bugWorker) return;
                    bugWorker.areas.add(area);
                    if (!bugWorker.roles.has('qa') && !bugWorker.roles.has('dev')) bugWorker.roles.add('dev');
                    const bugEst = parseFloat(bug['Original Estimation'] || 0);
                    bugWorker.bugItems.push({
                        id: bug['ID'],
                        storyId: story.id,
                        title: bug['Title'] || 'Untitled Bug',
                        state: bug['State'],
                        area,
                        estHours: bugEst
                    });
                    if (bugEst > 0) {
                        bugWorker.totalEstHours += bugEst;
                        bugWorker.totalRemainingHours += bugEst;
                    } else {
                        bugWorker.hasUnestimated = true;
                    }
                }
            });

            if (isClosedStory) return;

            const allTasks = story.tasks || [];
            // Developer workload
            if (devPerson) {
                const allDevTasks = allTasks.filter(t =>
                    ['Development', 'DB Modification'].includes(t['Activity']) &&
                    t['State'] !== 'To Be Reviewed'
                );
                const activeDevTasks = allDevTasks.filter(t => t['State'] !== 'Closed');
                const totalDevEst = allDevTasks.reduce((acc, t) => acc + parseFloat(t['Original Estimation'] || 0), 0);
                const activeDevEst = activeDevTasks.reduce((acc, t) => acc + parseFloat(t['Original Estimation'] || 0), 0);
                const devActual = parseFloat(story.devActualTime || 0);

                if (isSupport) {
                    const rem = totalDevEst > 0 ? Math.max(0, totalDevEst - devActual) : 0;
                    const isOver = totalDevEst > 0 && devActual >= totalDevEst;
                    const isUnest = totalDevEst <= 0;
                    devPerson.supportItems.push({
                        id: story.id,
                        storyId: story.id,
                        title: story.title || 'Support Log',
                        state: story.state,
                        area,
                        role: 'dev',
                        estHours: totalDevEst,
                        actualHours: devActual,
                        remainingHours: rem,
                        isOverrun: isOver,
                        isUnestimated: isUnest
                    });
                    if (activeDevTasks.length > 0 && totalDevEst > 0) {
                        devPerson.totalEstHours += totalDevEst;
                        devPerson.totalActualHours += devActual;
                        devPerson.totalRemainingHours += rem;
                        if (isOver) devPerson.hasOverrun = true;
                    } else {
                        devPerson.hasUnestimated = true;
                    }
                    seenTaskStories.set(`${devPerson.name}|${story.id}|dev`, true);
                } else if (activeDevTasks.length > 0) {
                    const rem = totalDevEst > 0 ? Math.max(0, totalDevEst - devActual) : 0;
                    const isOver = totalDevEst > 0 && devActual >= totalDevEst;
                    const isUnest = activeDevEst <= 0;
                    devPerson.activeItems.push({
                        kind: 'story',
                        id: story.id,
                        storyId: story.id,
                        title: story.title || 'Untitled Story',
                        state: story.state,
                        area,
                        role: 'dev',
                        estHours: totalDevEst,
                        actualHours: devActual,
                        remainingHours: rem,
                        isOverrun: isOver,
                        isUnestimated: isUnest,
                        openPrCount: activePrs.length,
                        pendingReviewPrCount: pendingReviewPrs.length
                    });
                    devPerson.totalEstHours += totalDevEst;
                    devPerson.totalActualHours += devActual;
                    devPerson.totalRemainingHours += rem;
                    devPerson.openPrCount += activePrs.length;
                    devPerson.pendingReviewPrCount += pendingReviewPrs.length;
                    if (isOver) devPerson.hasOverrun = true;
                    if (isUnest) devPerson.hasUnestimated = true;
                    seenTaskStories.set(`${devPerson.name}|${story.id}|dev`, true);
                } else if (isRegular && !seenTaskStories.has(`${devPerson.name}|${story.id}|dev`)) {
                    devPerson.queuedItems.push({
                        id: story.id,
                        storyId: story.id,
                        title: story.title || 'Untitled Story',
                        state: story.state,
                        area,
                        role: 'dev',
                        estHours: totalDevEst,
                        openPrCount: activePrs.length,
                        pendingReviewPrCount: pendingReviewPrs.length
                    });
                }
            }

            // Tester workload
            if (qaPerson) {
                const allTestTasks = allTasks.filter(t =>
                    t['Activity'] === 'Testing' &&
                    t['State'] !== 'To Be Reviewed'
                );
                const activeTestTasks = allTestTasks.filter(t => t['State'] !== 'Closed');
                const totalTestEst = allTestTasks.reduce((acc, t) => acc + parseFloat(t['Original Estimation'] || 0), 0);
                const activeTestEst = activeTestTasks.reduce((acc, t) => acc + parseFloat(t['Original Estimation'] || 0), 0);
                const testActual = parseFloat(story.testActualTime || 0);

                if (isSupport) {
                    // Only add as separate support item if devPerson !== qaPerson
                    if (!devPerson || devPerson.name !== qaPerson.name) {
                        const rem = totalTestEst > 0 ? Math.max(0, totalTestEst - testActual) : 0;
                        const isOver = totalTestEst > 0 && testActual >= totalTestEst;
                        const isUnest = totalTestEst <= 0;
                        qaPerson.supportItems.push({
                            id: story.id,
                            storyId: story.id,
                            title: story.title || 'Support Log',
                            state: story.state,
                            area,
                            role: 'qa',
                            estHours: totalTestEst,
                            actualHours: testActual,
                            remainingHours: rem,
                            isOverrun: isOver,
                            isUnestimated: isUnest
                        });
                        if (activeTestTasks.length > 0 && totalTestEst > 0) {
                            qaPerson.totalEstHours += totalTestEst;
                            qaPerson.totalActualHours += testActual;
                            qaPerson.totalRemainingHours += rem;
                            if (isOver) qaPerson.hasOverrun = true;
                        } else {
                            qaPerson.hasUnestimated = true;
                        }
                    }
                } else if (activeTestTasks.length > 0) {
                    const rem = totalTestEst > 0 ? Math.max(0, totalTestEst - testActual) : 0;
                    const isOver = totalTestEst > 0 && testActual >= totalTestEst;
                    const isUnest = activeTestEst <= 0;
                    qaPerson.activeItems.push({
                        kind: 'story',
                        id: story.id,
                        storyId: story.id,
                        title: story.title || 'Untitled Story',
                        state: story.state,
                        area,
                        role: 'qa',
                        estHours: totalTestEst,
                        actualHours: testActual,
                        remainingHours: rem,
                        isOverrun: isOver,
                        isUnestimated: isUnest,
                        openPrCount: activePrs.length,
                        pendingReviewPrCount: pendingReviewPrs.length
                    });
                    qaPerson.totalEstHours += totalTestEst;
                    qaPerson.totalActualHours += testActual;
                    qaPerson.totalRemainingHours += rem;
                    if (isOver) qaPerson.hasOverrun = true;
                    if (isUnest) qaPerson.hasUnestimated = true;
                } else if (isRegular && (story.state === 'Resolved' || story.state === 'Active' || story.state === 'Active - With Bugs')) {
                    qaPerson.queuedItems.push({
                        id: story.id,
                        storyId: story.id,
                        title: story.title || 'Untitled Story',
                        state: story.state,
                        area,
                        role: 'qa',
                        estHours: totalTestEst,
                        openPrCount: 0,
                        pendingReviewPrCount: 0
                    });
                }
            }
        });

        // Compute start reference for dateEngine
        const startRef = new Date();
        if (startRef.getHours() < CONFIG.START_HOUR) {
            startRef.setHours(CONFIG.START_HOUR, 0, 0, 0);
        } else if (startRef.getHours() >= CONFIG.END_HOUR) {
            startRef.setDate(startRef.getDate() + 1);
            startRef.setHours(CONFIG.START_HOUR, 0, 0, 0);
        }

        const people = Array.from(peopleMap.values()).map(p => {
            const hasAnyWork = p.activeItems.length > 0 || p.supportItems.length > 0 || p.bugItems.length > 0;
            if (p.totalRemainingHours > 0) {
                p.freeDate = dateEngine.addWorkingHours(new Date(startRef), p.totalRemainingHours, p.name);
                p.workingDaysLeft = this.countWorkingDaysUntil(p.freeDate, p.name);
            } else {
                p.freeDate = hasAnyWork ? null : todayNoon;
                p.workingDaysLeft = 0;
            }

            if (p.onVacationToday) {
                p.status = 'vacation';
            } else if (!hasAnyWork) {
                p.status = 'free';
            } else if (p.hasOverrun || p.totalRemainingHours > workHoursPerDay * 8) {
                p.status = 'overloaded';
            } else if (p.totalRemainingHours > 0 && p.workingDaysLeft <= 2) {
                p.status = 'soon';
            } else if (p.totalRemainingHours === 0 && (p.supportItems.length > 0 || p.bugItems.length > 0 || p.hasUnestimated)) {
                p.status = 'support_bug';
            } else {
                p.status = 'busy';
            }
            return p;
        });

        return {
            people,
            areas: Array.from(allAreasSet).sort()
        };
    },
    renderWorkloadTimeline(person, forecastDays) {
        const workHoursPerDay = CONFIG.WORKING_HOURS || 5;
        let remToAllocate = person.totalRemainingHours;
        const cells = forecastDays.map(day => {
            if (person.vacationSet.has(day.dateStr)) {
                return `<div class="h-6 flex-1 min-w-[26px] rounded bg-purple-100 border border-purple-300 text-purple-700 text-[9px] font-bold flex items-center justify-center" title="${day.dayLabel} ${day.shortDate}: Vacation">V</div>`;
            }
            if (remToAllocate > 0) {
                const used = Math.min(remToAllocate, workHoursPerDay);
                remToAllocate -= used;
                const isPartial = used < workHoursPerDay - 0.1;
                const cls = person.hasOverrun
                    ? 'bg-rose-500 text-white'
                    : isPartial
                        ? 'bg-amber-400 text-amber-950'
                        : 'bg-blue-500 text-white';
                return `<div class="h-6 flex-1 min-w-[26px] rounded ${cls} text-[9px] font-bold flex items-center justify-center" title="${day.dayLabel} ${day.shortDate}: ${used.toFixed(1)}h scheduled">${used.toFixed(0)}h</div>`;
            }
            if (person.hasUnestimated && (person.supportItems.length > 0 || person.bugItems.length > 0) && day === forecastDays[0]) {
                return `<div class="h-6 flex-1 min-w-[26px] rounded bg-amber-100 border border-amber-300 text-amber-800 text-[9px] font-bold flex items-center justify-center" title="${day.dayLabel} ${day.shortDate}: Unestimated Support/Bug">?</div>`;
            }
            return `<div class="h-6 flex-1 min-w-[26px] rounded bg-emerald-50 border border-emerald-200 text-emerald-600 text-[9px] font-bold flex items-center justify-center" title="${day.dayLabel} ${day.shortDate}: Free">✓</div>`;
        });
        return `
            <div class="mt-3 pt-3 border-t border-gray-100">
                <div class="flex items-center justify-between mb-1.5">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-gray-400">10-Day Forecast</span>
                    ${remToAllocate > 0 ? `<span class="text-[10px] font-bold text-rose-600">+${remToAllocate.toFixed(1)}h beyond 10d</span>` : ''}
                </div>
                <div class="flex gap-1">
                    ${forecastDays.map((d, i) => `
                        <div class="flex-1 min-w-[26px] flex flex-col items-center gap-0.5">
                            <span class="text-[8px] font-medium text-gray-400">${d.dayLabel.slice(0, 2)}</span>
                            ${cells[i]}
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    },
    renderWorkloadPersonCard(person, forecastDays) {
        const statusStyles = {
            free:        { label: 'Free Now',          badge: 'bg-emerald-100 text-emerald-700 border-emerald-300', bar: 'border-l-emerald-500' },
            soon:        { label: 'Free Soon',         badge: 'bg-amber-100 text-amber-800 border-amber-300',       bar: 'border-l-amber-400' },
            busy:        { label: 'Busy',              badge: 'bg-blue-100 text-blue-700 border-blue-300',          bar: 'border-l-blue-500' },
            overloaded:  { label: 'Overloaded / Overrun', badge: 'bg-rose-100 text-rose-700 border-rose-300',       bar: 'border-l-rose-500' },
            support_bug: { label: 'Support / Bugs',    badge: 'bg-orange-100 text-orange-700 border-orange-300',    bar: 'border-l-orange-400' },
            vacation:    { label: 'On Vacation',       badge: 'bg-purple-100 text-purple-700 border-purple-300',    bar: 'border-l-purple-500' }
        };
        const st = statusStyles[person.status] || statusStyles.busy;
        const roleBadges = [];
        if (person.roles.has('dev')) roleBadges.push('<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-bold">DEV</span>');
        if (person.roles.has('qa')) roleBadges.push('<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-bold">QA</span>');

        const freeText = person.onVacationToday
            ? `Vacation today${person.freeDate && person.totalRemainingHours > 0 ? ` · Est. free ${this.formatFreeDateLabel(person.freeDate, person.workingDaysLeft)}` : ''}`
            : person.status === 'free'
                ? 'Available right now'
                : person.freeDate
                    ? `Est. free: ${this.formatFreeDateLabel(person.freeDate, person.workingDaysLeft)}`
                    : 'Needs estimate (active unestimated work)';

        const initials = person.name.split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
        const areaList = Array.from(person.areas);
        const workHoursPerDay = CONFIG.WORKING_HOURS || 5;
        const loadPct = Math.min(100, Math.round((person.totalRemainingHours / (workHoursPerDay * 10)) * 100));
        const loadColor = person.hasOverrun || person.totalRemainingHours > workHoursPerDay * 8
            ? 'bg-rose-500'
            : person.totalRemainingHours > workHoursPerDay * 2
                ? 'bg-blue-500'
                : person.totalRemainingHours > 0
                    ? 'bg-amber-400'
                    : 'bg-emerald-400';

        const activeHtml = person.activeItems.map(item => `
            <div onclick="ui.openStoryModal('${escapeHtml(item.storyId)}')" class="cursor-pointer flex items-start justify-between gap-2 p-2 rounded-lg bg-gray-50 hover:bg-blue-50 border border-gray-100 hover:border-blue-200 transition-colors">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="font-mono text-[11px] font-bold text-google-blue">#${escapeHtml(item.id)}</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded bg-white border border-gray-200 text-gray-600 font-medium">${escapeHtml(item.state)}</span>
                        <span class="text-[10px] text-gray-400">${escapeHtml(item.area)}</span>
                        ${item.role === 'qa' ? '<span class="text-[9px] px-1 rounded bg-emerald-100 text-emerald-700 font-bold">QA</span>' : ''}
                        ${item.openPrCount > 0 ? `<span class="text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 font-bold" title="${item.openPrCount} active PR(s)${item.pendingReviewPrCount > 0 ? `, ${item.pendingReviewPrCount} waiting review` : ''}">PR ${item.openPrCount}${item.pendingReviewPrCount > 0 ? ' ⏳' : ''}</span>` : ''}
                    </div>
                    <div class="text-xs text-gray-700 font-medium truncate mt-0.5" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
                </div>
                <div class="text-right shrink-0">
                    ${item.isOverrun
                        ? `<span class="text-[10px] font-bold text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">Overrun</span>`
                        : item.isUnestimated
                            ? `<span class="text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">No Est</span>`
                            : `<span class="text-xs font-mono font-bold text-gray-800">${item.remainingHours.toFixed(1)}h</span>`
                    }
                    <div class="text-[9px] text-gray-400 font-mono">${item.actualHours.toFixed(1)}/${item.estHours.toFixed(1)}h</div>
                </div>
            </div>
        `).join('');

        const supportHtml = person.supportItems.map(item => `
            <div onclick="ui.openStoryModal('${escapeHtml(item.storyId)}')" class="cursor-pointer flex items-center justify-between gap-2 p-2 rounded-lg bg-amber-50/70 hover:bg-amber-100/70 border border-amber-200 transition-colors">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                        <span class="text-[10px] font-bold text-amber-700">🎧 #${escapeHtml(item.id)}</span>
                        <span class="text-[10px] text-amber-600">${escapeHtml(item.state)}</span>
                    </div>
                    <div class="text-xs text-gray-700 truncate" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
                </div>
                <span class="text-[10px] font-mono font-bold text-amber-800 shrink-0">${item.isUnestimated ? 'No Est' : `${item.remainingHours.toFixed(1)}h`}</span>
            </div>
        `).join('');

        const bugsHtml = person.bugItems.map(item => `
            <div onclick="ui.openStoryModal('${escapeHtml(item.storyId)}')" class="cursor-pointer flex items-center justify-between gap-2 p-2 rounded-lg bg-rose-50/70 hover:bg-rose-100/70 border border-rose-200 transition-colors">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                        <span class="text-[10px] font-bold text-rose-700">🐞 #${escapeHtml(item.id)}</span>
                        <span class="text-[10px] text-rose-600">${escapeHtml(item.state)}</span>
                    </div>
                    <div class="text-xs text-gray-700 truncate" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
                </div>
                <span class="text-[10px] font-mono font-bold text-rose-800 shrink-0">${item.estHours > 0 ? `${item.estHours.toFixed(1)}h` : 'No Est'}</span>
            </div>
        `).join('');

        const queuedHtml = person.queuedItems.length > 0 ? `
            <details class="mt-2 group">
                <summary class="cursor-pointer text-[11px] font-semibold text-gray-500 hover:text-gray-700 select-none">
                    ⏳ Queue (${person.queuedItems.length} assigned, not activated)
                </summary>
                <div class="mt-1.5 space-y-1">
                    ${person.queuedItems.map(q => `
                        <div onclick="ui.openStoryModal('${escapeHtml(q.storyId)}')" class="cursor-pointer flex items-center justify-between gap-2 px-2 py-1 rounded bg-gray-50 hover:bg-gray-100 text-[11px] border border-gray-100">
                            <span class="truncate text-gray-600"><span class="font-mono font-bold text-gray-500">#${escapeHtml(q.id)}</span> ${escapeHtml(q.title)}</span>
                            <span class="text-[10px] text-gray-400 shrink-0">${escapeHtml(q.state)}${q.estHours > 0 ? ` · ${q.estHours.toFixed(0)}h` : ''}</span>
                        </div>
                    `).join('')}
                </div>
            </details>
        ` : '';

        return `
            <div class="bg-white rounded-2xl border border-gray-200 border-l-4 ${st.bar} shadow-sm hover:shadow-md transition-shadow p-4 flex flex-col">
                <!-- Card Header -->
                <div class="flex items-start justify-between gap-3">
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="w-10 h-10 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center font-bold text-sm text-slate-700 shrink-0">${escapeHtml(initials)}</div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <h3 class="font-bold text-sm text-gray-800 truncate">${escapeHtml(person.name)}</h3>
                                ${roleBadges.join('')}
                            </div>
                            <div class="text-[11px] text-gray-400 truncate mt-0.5">${escapeHtml(areaList.join(' · ') || 'No Area')}</div>
                        </div>
                    </div>
                    <span class="px-2.5 py-1 rounded-full text-[11px] font-bold border shrink-0 ${st.badge}">${st.label}</span>
                </div>

                <!-- Availability & Remaining Hours -->
                <div class="mt-3 p-2.5 rounded-xl bg-gray-50 border border-gray-100">
                    <div class="flex items-center justify-between gap-2 text-xs">
                        <span class="font-semibold text-gray-700">${escapeHtml(freeText)}</span>
                        <span class="font-mono font-bold text-gray-800 shrink-0">${person.totalRemainingHours.toFixed(1)}h <span class="text-[10px] font-normal text-gray-400">rem</span></span>
                    </div>
                    <div class="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden mt-2">
                        <div class="h-full rounded-full transition-all duration-500 ${loadColor}" style="width: ${loadPct}%"></div>
                    </div>
                    <div class="flex items-center justify-between text-[10px] text-gray-400 mt-1.5 flex-wrap gap-1">
                        <span>Est: <b class="text-gray-600">${person.totalEstHours.toFixed(1)}h</b> · Actual: <b class="text-gray-600">${person.totalActualHours.toFixed(1)}h</b></span>
                        <span class="flex items-center gap-1.5">
                            ${person.hasOverrun ? '<span class="text-rose-600 font-bold">⚠ Overrun</span>' : ''}
                            ${person.hasUnestimated ? '<span class="text-amber-600 font-bold">+ Unestimated</span>' : ''}
                            ${person.openPrCount > 0 ? `<span class="text-indigo-600 font-bold">PR: ${person.openPrCount}</span>` : ''}
                        </span>
                    </div>
                    ${person.upcomingVacations.length > 0 ? `
                        <div class="text-[10px] text-purple-700 mt-1.5 font-medium">📅 Upcoming vacation: ${person.upcomingVacations.map(d => escapeHtml(d)).join(', ')}</div>
                    ` : ''}
                </div>

                <!-- Active Work Items -->
                <div class="mt-3 space-y-1.5 flex-1">
                    ${activeHtml}${supportHtml}${bugsHtml}
                    ${!activeHtml && !supportHtml && !bugsHtml ? `
                        <div class="text-xs text-emerald-700 bg-emerald-50/70 border border-dashed border-emerald-200 rounded-lg p-3 text-center font-medium">
                            No active tasks, support logs, or open bugs
                        </div>
                    ` : ''}
                    ${queuedHtml}
                </div>

                <!-- 10-Day Forecast Strip -->
                ${this.renderWorkloadTimeline(person, forecastDays)}
            </div>
        `;
    },
    renderWorkload() {
        const container = document.getElementById('workload-container');
        const summaryEl = document.getElementById('workload-summary');
        if (!container) return;

        const { people, areas } = this.buildWorkloadData();
        const areaFilterEl = document.getElementById('wl-area-filter');
        if (areaFilterEl) {
            const prevArea = areaFilterEl.value;
            areaFilterEl.innerHTML = '<option value="all">All Areas</option>' +
                areas.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
            if (areas.includes(prevArea)) areaFilterEl.value = prevArea;
        }

        // Summary KPIs (always calculated over full team)
        const counts = {
            total: people.length,
            free: people.filter(p => p.status === 'free').length,
            soon: people.filter(p => p.status === 'soon').length,
            busy: people.filter(p => p.status === 'busy').length,
            overloaded: people.filter(p => p.status === 'overloaded').length,
            support_bug: people.filter(p => p.supportItems.length > 0 || p.bugItems.length > 0).length,
            vacation: people.filter(p => p.onVacationToday).length
        };

        const currentStatus = (document.getElementById('wl-status-filter')?.value) || 'all';
        if (summaryEl) {
            const kpiCard = (key, label, value, colorCls, activeRing) => `
                <button onclick="ui.setWorkloadStatusFilter('${key}')" class="text-left p-3.5 rounded-xl border bg-white shadow-sm hover:shadow transition-all ${currentStatus === key ? activeRing : 'border-gray-200'}">
                    <div class="text-[11px] font-semibold text-gray-500">${label}</div>
                    <div class="text-2xl font-black mt-0.5 ${colorCls}">${value}</div>
                </button>
            `;
            summaryEl.innerHTML = [
                kpiCard('all', '👥 Total Team', counts.total, 'text-gray-800', 'border-google-blue ring-2 ring-blue-100'),
                kpiCard('free', '🟢 Free Now', counts.free, 'text-emerald-600', 'border-emerald-500 ring-2 ring-emerald-100'),
                kpiCard('soon', '🟡 Free Soon (≤2d)', counts.soon, 'text-amber-600', 'border-amber-400 ring-2 ring-amber-100'),
                kpiCard('overloaded', '🔴 Overloaded', counts.overloaded, 'text-rose-600', 'border-rose-500 ring-2 ring-rose-100'),
                kpiCard('support_bug', '🟠 Support / Bugs', counts.support_bug, 'text-orange-600', 'border-orange-400 ring-2 ring-orange-100'),
                kpiCard('vacation', '🟣 On Vacation', counts.vacation, 'text-purple-600', 'border-purple-500 ring-2 ring-purple-100')
            ].join('');
        }

        // Apply filters
        const search = (document.getElementById('wl-search')?.value || '').trim().toLowerCase();
        const roleFilter = document.getElementById('wl-role-filter')?.value || 'all';
        const areaFilter = areaFilterEl?.value || 'all';
        const sortBy = document.getElementById('wl-sort')?.value || 'availability';

        let filtered = people.filter(p => {
            if (roleFilter !== 'all' && !p.roles.has(roleFilter)) return false;
            if (areaFilter !== 'all' && !p.areas.has(areaFilter)) return false;
            if (currentStatus === 'support_bug') {
                if (p.supportItems.length === 0 && p.bugItems.length === 0) return false;
            } else if (currentStatus === 'vacation') {
                if (!p.onVacationToday) return false;
            } else if (currentStatus !== 'all' && p.status !== currentStatus) {
                return false;
            }
            if (search) {
                const haystack = [
                    p.name,
                    ...Array.from(p.areas),
                    ...p.activeItems.map(i => `${i.id} ${i.title}`),
                    ...p.supportItems.map(i => `${i.id} ${i.title}`),
                    ...p.bugItems.map(i => `${i.id} ${i.title}`),
                    ...p.queuedItems.map(i => `${i.id} ${i.title}`)
                ].join(' ').toLowerCase();
                if (!haystack.includes(search)) return false;
            }
            return true;
        });

        // Sort
        const statusOrder = { free: 0, soon: 1, busy: 2, support_bug: 3, overloaded: 4, vacation: 5 };
        filtered.sort((a, b) => {
            if (sortBy === 'name') return a.name.localeCompare(b.name);
            if (sortBy === 'load_desc') return b.totalRemainingHours - a.totalRemainingHours || a.name.localeCompare(b.name);
            return (statusOrder[a.status] - statusOrder[b.status]) || (a.totalRemainingHours - b.totalRemainingHours) || a.name.localeCompare(b.name);
        });

        if (filtered.length === 0) {
            container.innerHTML = `
                <div class="bg-white rounded-2xl border border-dashed border-gray-300 p-12 text-center text-gray-400">
                    <div class="text-3xl mb-2">🔍</div>
                    <div class="font-semibold text-gray-600">No team members match the current filters</div>
                    <button onclick="document.getElementById('wl-search').value='';document.getElementById('wl-role-filter').value='all';document.getElementById('wl-area-filter').value='all';document.getElementById('wl-status-filter').value='all';ui.renderWorkload();" class="mt-3 btn btn-sm btn-primary">Reset Filters</button>
                </div>
            `;
            return;
        }

        const forecastDays = this.getNextWorkingDays(10);

        if (this.workloadViewMode === 'area') {
            const grouped = new Map();
            filtered.forEach(p => {
                const pAreas = p.areas.size > 0 ? Array.from(p.areas) : ['General Business Area'];
                pAreas.forEach(a => {
                    if (areaFilter !== 'all' && a !== areaFilter) return;
                    if (!grouped.has(a)) grouped.set(a, []);
                    grouped.get(a).push(p);
                });
            });
            container.innerHTML = Array.from(grouped.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([areaName, list]) => {
                const freeCount = list.filter(p => p.status === 'free').length;
                const busyCount = list.filter(p => p.status !== 'free' && p.status !== 'vacation').length;
                return `
                    <div class="bg-gray-50/70 rounded-2xl border border-gray-200 p-4 space-y-4">
                        <div class="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-gray-200">
                            <h3 class="text-base font-bold text-gray-800">${escapeHtml(areaName)}</h3>
                            <div class="flex items-center gap-2 text-xs">
                                <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-bold">${freeCount} Free</span>
                                <span class="px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-bold">${busyCount} Active</span>
                                <span class="px-2 py-0.5 rounded-full bg-gray-200 text-gray-700 font-bold">${list.length} Total</span>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4">
                            ${list.map(p => this.renderWorkloadPersonCard(p, forecastDays)).join('')}
                        </div>
                    </div>
                `;
            }).join('');
        } else {
            container.innerHTML = `
                <div class="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4">
                    ${filtered.map(p => this.renderWorkloadPersonCard(p, forecastDays)).join('')}
                </div>
            `;
        }
    },
   openStoryModal(storyId) {
    const s = currentData.find(item => item.id.toString() === storyId.toString());
    if (!s) return;
    const modal = document.getElementById('story-modal');
    const title = document.getElementById('modal-title');
    const body = document.getElementById('modal-body');
    title.innerText = `[#${s.id}] ${s.title}`;

    const timelineContainerId = `story-timeline-container-${s.id}`;
    const timelineBlockHtml = `
        <div class="mt-6 border-t-2 border-dashed border-indigo-200 pt-4">
            <h4 class="font-bold text-slate-700 text-sm mb-3 flex items-center gap-2">
                📅 Story Timeline
                <span class="text-[10px] font-normal text-gray-400">(PO + Backlog + Dev + PR Review + Testing)</span>
            </h4>
            <div id="${timelineContainerId}"></div>
        </div>
    `;

    if (isBacklogStory(s)) {
        body.innerHTML = `
            <div class="grid grid-cols-2 gap-4 text-sm">
                <div class="bg-slate-50 p-3 rounded-lg"><p class="text-gray-500 text-xs font-bold uppercase">Business Area</p><p class="font-semibold text-slate-700">${escapeHtml(s.area)}</p></div>
                <div class="bg-slate-50 p-3 rounded-lg"><p class="text-gray-500 text-xs font-bold uppercase">Priority</p><p class="font-semibold text-slate-700">P${escapeHtml(s.priority)}</p></div>
            </div>
            <div class="bg-purple-50 p-4 rounded-xl border border-purple-200">
                <div class="flex items-center gap-2 text-purple-700"><span class="text-lg">📋</span><span class="font-bold">This story is in the Backlog</span></div>
                <p class="text-sm text-slate-600 mt-2">State: ${escapeHtml(s.state)}</p>
                ${s.expectedRelease ? `<p class="text-sm text-slate-600">Expected Release: ${escapeHtml(s.expectedRelease.toLocaleDateString('en-GB'))}</p>` : ''}
                ${s.assignedTo ? `<p class="text-sm text-slate-600">Assigned To: ${escapeHtml(s.assignedTo)}</p>` : ''}
            </div>
            <div class="mt-6 p-4 bg-google-blue-light rounded-xl border border-google-blue/30">
                <div class="flex justify-between items-center"><span class="text-xs font-bold text-slate-500 uppercase">Client Release Date</span><span class="text-sm font-bold text-slate-700">${s.expectedRelease instanceof Date ? escapeHtml(s.expectedRelease.toLocaleDateString()) : 'Not Scheduled'}</span></div>
            </div>
            ${isRegularStory(s) ? timelineBlockHtml : ''}
        `;
    } else {
        const nonTestTasks = s.tasks.filter(t => t['Activity'] !== 'Testing' && t['Activity'] !== 'Preparation');
        body.innerHTML = `
            <div class="grid grid-cols-2 gap-4 text-sm">
                <div class="bg-slate-50 p-3 rounded-lg"><p class="text-gray-500 text-xs font-bold uppercase">Business Area</p><p class="font-semibold text-slate-700">${escapeHtml(s.area)}</p></div>
                <div class="bg-slate-50 p-3 rounded-lg"><p class="text-gray-500 text-xs font-bold uppercase">Priority</p><p class="font-semibold text-slate-700">P${escapeHtml(s.priority)}</p></div>
            </div>
            <div class="space-y-4">
                <h4 class="font-bold text-google-blue border-b pb-1">🛠 Development Details</h4>
                <div class="grid grid-cols-2 gap-2 text-xs"><p><b>Assigned To:</b> ${escapeHtml(s.assignedTo)}</p><p><b>Dev End:</b> ${s.calc.devEnd instanceof Date ? escapeHtml(s.calc.devEnd.toLocaleString()) : 'TBD'}</p></div>
                <div class="space-y-1">${nonTestTasks.map(t => `
                    <div class="flex justify-between text-[11px] bg-white border p-2 rounded shadow-sm">
                        <span class="flex items-start gap-2"><span class="font-mono text-google-blue font-bold bg-google-blue-light px-1 rounded">#${escapeHtml(t['ID'])}</span><span>${escapeHtml(t['Title'])}</span></span>
                        <span class="px-2 rounded h-fit ${t['State'] === 'Closed' ? 'bg-google-green-light text-google-green' : 'bg-google-yellow-light text-amber-700'}">${escapeHtml(t['State'])}</span>
                    </div>
                `).join('')}</div>
            </div>
            ${this.renderPullRequestsForStory(s)}
            <div class="space-y-4">
                <h4 class="font-bold text-purple-700 border-b pb-1">🔍 QA & Testing</h4>
                <div class="grid grid-cols-2 gap-2 text-xs"><p><b>Tester:</b> ${escapeHtml(s.tester)}</p><p><b>Test End:</b> ${s.calc.testEnd instanceof Date ? escapeHtml(s.calc.testEnd.toLocaleString()) : 'Waiting'}</p></div>
                <div class="space-y-1">${s.testCases && s.testCases.length > 0 ? s.testCases.map(tc => `
                    <div class="flex justify-between text-[11px] bg-white border p-2 rounded shadow-sm">
                        <span>TC #${escapeHtml(tc.id)}</span>
                        <span class="font-bold ${tc.state === 'Pass' ? 'text-google-green' : 'text-google-red'}">${escapeHtml(tc.state)}</span>
                    </div>
                `).join('') : '<p class="text-xs text-gray-400 italic">No test cases linked yet.</p>'}</div>
            </div>
            ${s.bugs && s.bugs.length > 0 ? `
                <div class="space-y-2">
                    <h4 class="font-bold text-google-red border-b pb-1">🐞 Bugs (${s.bugs.length})</h4>
                    ${s.bugs.map(b => `
                        <div class="text-[11px] border-l-2 border-google-red pl-2 py-1">
                            <div class="flex justify-between items-start gap-2">
                                <p class="font-bold flex-1">
                                    <span class="font-mono text-google-red bg-google-red-light px-1.5 py-0.5 rounded text-[10px] mr-1">#${escapeHtml(b['ID'])}</span>
                                    ${escapeHtml(b['Title'])}
                                </p>
                            </div>
                            <p class="text-gray-500 mt-0.5">
                                <span class="font-bold">State:</span> ${escapeHtml(b['State'])} |
                                <span class="font-bold">Estimation:</span> ${escapeHtml(b['Original Estimation'])}h |
                                <span class="font-bold">Assigned To:</span> ${escapeHtml(b['Assigned To'] || 'Unassigned')}
                            </p>
                        </div>
                    `).join('')}
                </div>
            ` : ''}
            <div class="mt-6 p-4 bg-google-blue-light rounded-xl border border-google-blue/30">
                <div class="flex justify-between items-center mb-2"><span class="text-xs font-bold text-google-blue uppercase">Internal Delivery Target</span><span class="text-sm font-bold text-google-blue">${s.calc.finalEnd instanceof Date ? escapeHtml(s.calc.finalEnd.toLocaleString()) : 'Calculating...'}</span></div>
                <div class="flex justify-between items-center"><span class="text-xs font-bold text-slate-500 uppercase">Client Release Date</span><span class="text-sm font-bold text-slate-700">${s.expectedRelease instanceof Date ? escapeHtml(s.expectedRelease.toLocaleDateString()) : 'Not Scheduled'}</span></div>
            </div>
            ${timelineBlockHtml}
        `;
    }
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    // ✅ Load timeline lazily (async, after modal is shown)
    if (isRegularStory(s)) {
        timelineManager.loadAndRender(s, timelineContainerId);
    }
},
    closeModal() {
        document.getElementById('story-modal').classList.add('hidden');
        document.body.style.overflow = 'auto';
    },
    openCommentsModal(storyId) {
        const s = currentData.find(item => item.id.toString() === storyId.toString());
        if (!s) return;
        const modal = document.getElementById('story-modal');
        const title = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        title.innerText = `[#${s.id}] Standup Updates`;
        const comments = getStandupComments(s.id);
        body.innerHTML = `
            <div class="bg-slate-50/30 px-2">
                <div class="flex gap-2 mb-4">
                    <input type="text" id="kanban-comment-input" placeholder="Add new update and press Enter..." class="form-input flex-1" onkeypress="if(event.key === 'Enter') { commentManager.updateComment('${s.id}', this.value); this.value=''; ui.openCommentsModal('${s.id}'); ui.renderKanban(); }">
                </div>
                <div class="space-y-3 max-h-[60vh] overflow-y-auto pr-2">
                    ${comments.slice().reverse().map(c => `
                        <div class="bg-white p-3 rounded-xl border border-google-blue/20 shadow-sm">
                            <div class="flex justify-between items-center mb-2"><span class="text-[10px] font-bold text-google-blue bg-google-blue-light px-2 py-1 rounded">${escapeHtml(c.date)}</span></div>
                            <p class="text-sm text-slate-700 leading-relaxed italic">"${escapeHtml(c.text)}"</p>
                        </div>
                    `).join('')}
                    ${comments.length === 0 ? '<div class="text-center p-6 text-gray-400 italic text-sm">No updates recorded yet.</div>' : ''}
                </div>
            </div>
        `;
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
        setTimeout(() => {
            const input = document.getElementById('kanban-comment-input');
            if (input) input.focus();
        }, 100);
    },
    showModalWithTitleAndStories(title, stories) {
        const modal = document.getElementById('story-modal');
        const titleEl = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        titleEl.innerText = title;
        const grouped = stories.reduce((acc, s) => {
            const area = s.area || "General";
            if (!acc[area]) acc[area] = [];
            acc[area].push(s);
            return acc;
        }, {});
        let html = '<div class="space-y-4">';
        for (const area in grouped) {
            html += `<div class="border-b pb-2"><h4 class="font-bold text-google-blue">${escapeHtml(area)}</h4>`;
            grouped[area].forEach(s => {
                html += `
                    <div class="flex justify-between items-center border-b border-gray-100 py-1 hover:bg-gray-50 cursor-pointer" onclick="ui.openStoryModal('${s.id}')">
                        <span class="text-sm">#${s.id} - ${escapeHtml(s.title)}</span>
                        <span class="status-badge ${s.state === 'Tested' ? 'status-tested' : 'status-active'}">${escapeHtml(s.state)}</span>
                    </div>
                `;
            });
            html += '</div>';
        }
        html += '</div>';
        body.innerHTML = html;
        modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    },
    showBranchModal(encodedBranch) {
    const branch = decodeURIComponent(encodedBranch);
    const nonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
    const activeStories = nonBacklog.filter(s =>
        (s.branch || 'N/A') === branch &&
        s.state !== 'Tested' &&
        s.state !== 'Closed'
    );
    this.showModalWithTitleAndStories(
        `Branch: ${escapeHtml(branch)} (${activeStories.length} active stories)`,
        activeStories
    );
},

showCustomerModal(encodedCustomer) {
    const customer = decodeURIComponent(encodedCustomer);
    const nonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
    const activeStories = nonBacklog.filter(s =>
        (s.customer || 'General') === customer &&
        s.state !== 'Tested' &&
        s.state !== 'Closed'
    );
    this.showModalWithTitleAndStories(
        `Customer: ${escapeHtml(customer)} (${activeStories.length} active stories)`,
        activeStories
    );
},
    getDailyActivityState() {
        if (!this._dailyActivityState) {
            const todayKey = this.getLocalDateKey(new Date());
            this._dailyActivityState = {
                preset: 'today',
                dateFrom: todayKey,
                dateTo: todayKey,
                view: 'timeline', // 'timeline' | 'standup' | 'grouped'
                search: '',
                status: 'all',
                branch: 'all',
                area: 'all',
                customer: 'all',
                owner: 'all',
                eventType: 'all',
                nature: 'all', // 'all' | 'state' | 'task_dev' | 'task_test' | 'bug' | 'pr' | 'story'
                onlyDelayed: false,
                showAllBranches: false,
                showAllAreas: false,
                collapsedBranches: {},
                expandedStories: {}
            };
        }
        return this._dailyActivityState;
    },
    getLocalDateKey(value) {
        if (!value) return null;
        const d = value instanceof Date ? value : new Date(value);
        if (isNaN(d.getTime())) return null;
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    },
    shiftLocalDateKey(dateKey, deltaDays) {
        const [y, m, d] = dateKey.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        dt.setDate(dt.getDate() + deltaDays);
        return this.getLocalDateKey(dt);
    },
    getDailyActivityRange() {
        const st = this.getDailyActivityState();
        const todayKey = this.getLocalDateKey(new Date());
        let fromKey = todayKey;
        let toKey = todayKey;
        let label = `Today (${todayKey})`;

        if (st.preset === 'yesterday') {
            const yKey = this.shiftLocalDateKey(todayKey, -1);
            fromKey = yKey;
            toKey = yKey;
            label = `Yesterday (${yKey})`;
        } else if (st.preset === 'last3') {
            fromKey = this.shiftLocalDateKey(todayKey, -2);
            toKey = todayKey;
            label = `Last 3 Days (${fromKey} → ${toKey})`;
        } else if (st.preset === 'last7') {
            fromKey = this.shiftLocalDateKey(todayKey, -6);
            toKey = todayKey;
            label = `Last 7 Days (${fromKey} → ${toKey})`;
        } else if (st.preset === 'custom') {
            fromKey = st.dateFrom || todayKey;
            toKey = st.dateTo || fromKey;
            if (fromKey > toKey) {
                const tmp = fromKey;
                fromKey = toKey;
                toKey = tmp;
            }
            label = fromKey === toKey ? fromKey : `${fromKey} → ${toKey}`;
        }

        // Compute previous period of equal length for KPI comparison
        const [fy, fm, fd] = fromKey.split('-').map(Number);
        const [ty, tm, td] = toKey.split('-').map(Number);
        const spanDays = Math.max(1, Math.round((new Date(ty, tm - 1, td) - new Date(fy, fm - 1, fd)) / (1000 * 60 * 60 * 24)) + 1);
        const prevToKey = this.shiftLocalDateKey(fromKey, -1);
        const prevFromKey = this.shiftLocalDateKey(prevToKey, -(spanDays - 1));

        return { fromKey, toKey, prevFromKey, prevToKey, spanDays, label, todayKey };
    },
    setDailyActivityPreset(preset) {
        const st = this.getDailyActivityState();
        const todayKey = this.getLocalDateKey(new Date());
        st.preset = preset;
        if (preset === 'today') {
            st.dateFrom = todayKey;
            st.dateTo = todayKey;
        } else if (preset === 'yesterday') {
            const yKey = this.shiftLocalDateKey(todayKey, -1);
            st.dateFrom = yKey;
            st.dateTo = yKey;
        } else if (preset === 'last3') {
            st.dateFrom = this.shiftLocalDateKey(todayKey, -2);
            st.dateTo = todayKey;
        } else if (preset === 'last7') {
            st.dateFrom = this.shiftLocalDateKey(todayKey, -6);
            st.dateTo = todayKey;
        }
        this.renderDailyActivity();
    },
    selectDailyActivityDate(dateKey) {
        const st = this.getDailyActivityState();
        const todayKey = this.getLocalDateKey(new Date());
        const yKey = this.shiftLocalDateKey(todayKey, -1);
        st.dateFrom = dateKey;
        st.dateTo = dateKey;
        if (dateKey === todayKey) st.preset = 'today';
        else if (dateKey === yKey) st.preset = 'yesterday';
        else st.preset = 'custom';
        this.renderDailyActivity();
    },
    updateDailyActivityDateRange() {
        const st = this.getDailyActivityState();
        const fromEl = document.getElementById('daily-date-from');
        const toEl = document.getElementById('daily-date-to');
        if (fromEl && fromEl.value) st.dateFrom = fromEl.value;
        if (toEl && toEl.value) st.dateTo = toEl.value;
        if (st.dateFrom && (!st.dateTo || st.dateTo < st.dateFrom)) {
            st.dateTo = st.dateFrom;
        }
        st.preset = 'custom';
        this.renderDailyActivity();
    },
    setDailyActivityView(view) {
        const st = this.getDailyActivityState();
        st.view = view;
        this.renderDailyActivity();
    },
    setDailyActivityFilter(key, value) {
        const st = this.getDailyActivityState();
        if (key === 'onlyDelayed') {
            st.onlyDelayed = value !== undefined ? Boolean(value) : !st.onlyDelayed;
        } else if (key === 'status' || key === 'branch' || key === 'area' || key === 'customer' || key === 'owner' || key === 'eventType' || key === 'nature') {
            st[key] = (st[key] === value && key !== 'eventType' && key !== 'owner' && key !== 'customer') ? 'all' : value;
        } else {
            st[key] = value;
        }
        this.renderDailyActivity();
    },
    clearDailyActivityFilters() {
        const st = this.getDailyActivityState();
        st.search = '';
        st.status = 'all';
        st.branch = 'all';
        st.area = 'all';
        st.customer = 'all';
        st.owner = 'all';
        st.eventType = 'all';
        st.nature = 'all';
        st.onlyDelayed = false;
        this.renderDailyActivity();
    },
    toggleDailySummaryExpand(kind) {
        const st = this.getDailyActivityState();
        if (kind === 'branches') st.showAllBranches = !st.showAllBranches;
        if (kind === 'areas') st.showAllAreas = !st.showAllAreas;
        this.renderDailyActivity();
    },
    toggleDailyBranchCollapse(branchKey) {
        const st = this.getDailyActivityState();
        st.collapsedBranches[branchKey] = !st.collapsedBranches[branchKey];
        this.renderDailyActivity();
    },
    toggleDailyStoryExpand(storyId, event) {
        if (event) event.stopPropagation();
        const st = this.getDailyActivityState();
        const key = String(storyId);
        st.expandedStories[key] = !st.expandedStories[key];
        this.renderDailyActivity();
    },
    isDateKeyInRange(dateKey, fromKey, toKey) {
        if (!dateKey) return false;
        return dateKey >= fromKey && dateKey <= toKey;
    },
    formatDailyTimestamp(ts, multiDay) {
        if (!ts) return '';
        const d = new Date(ts);
        if (isNaN(d.getTime())) return '';
        const timeStr = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        if (multiDay) {
            const dateStr = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
            return `${dateStr} ${timeStr}`;
        }
        return timeStr;
    },
    formatDailyRelativeTime(ts) {
        if (!ts) return '';
        const diffMs = Date.now() - ts;
        if (diffMs < 0) return 'just now';
        const mins = Math.floor(diffMs / 60000);
        if (mins < 1) return 'just now';
        if (mins < 60) return `${mins}m ago`;
        const hours = Math.floor(mins / 60);
        if (hours < 24) return `${hours}h ago`;
        const days = Math.floor(hours / 24);
        return `${days}d ago`;
    },
    getDailyNatureMeta(nature) {
        const map = {
            state:     { label: 'State Change', icon: '🔄', chipClass: 'bg-violet-100 text-violet-800 border-violet-200', barClass: 'bg-violet-500' },
            task_dev:  { label: 'Dev Work',     icon: '💻', chipClass: 'bg-blue-100 text-blue-800 border-blue-200',       barClass: 'bg-blue-500' },
            task_test: { label: 'QA / Testing', icon: '🧪', chipClass: 'bg-teal-100 text-teal-800 border-teal-200',       barClass: 'bg-teal-500' },
            bug:       { label: 'Bug Action',   icon: '🐞', chipClass: 'bg-rose-100 text-rose-800 border-rose-200',       barClass: 'bg-rose-500' },
            pr:        { label: 'Code / PR',    icon: '🔀', chipClass: 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200', barClass: 'bg-fuchsia-500' },
            story:     { label: 'Story Update', icon: '📝', chipClass: 'bg-slate-100 text-slate-700 border-slate-200',    barClass: 'bg-slate-500' }
        };
        return map[nature] || map.story;
    },
    analyzeStoryActivityInRange(story, fromKey, toKey) {
        const events = [];
        const actions = []; // Granular list: { nature, type, label, summary, actor, target, icon, badgeClass, ts, verified }
        let latestTs = 0;
        const considerTs = (val) => {
            if (!val) return 0;
            const d = val instanceof Date ? val : new Date(val);
            const t = d.getTime();
            if (!isNaN(t) && t > latestTs) latestTs = t;
            return isNaN(t) ? 0 : t;
        };
        const cleanActor = (name) => {
            const n = String(name || '').trim();
            return (!n || n === 'Unknown') ? '' : n;
        };
        const pushAction = (a) => {
            actions.push({
                nature: a.nature || 'story',
                type: a.type || 'updated',
                label: a.label || 'Updated',
                summary: a.summary || a.label || 'Updated',
                actor: cleanActor(a.actor),
                target: a.target || `#${story.id}`,
                icon: a.icon || '📝',
                badgeClass: a.badgeClass || 'bg-slate-100 text-slate-600 border-slate-200',
                ts: a.ts || 0,
                verified: a.verified !== false,
                url: a.url || null
            });
        };

        const createdKey = this.getLocalDateKey(story.createdDate);
        if (this.isDateKeyInRange(createdKey, fromKey, toKey)) {
            const ts = considerTs(story.createdDate);
            events.push({
                type: 'created',
                label: 'Created',
                icon: '🆕',
                badgeClass: 'bg-sky-100 text-sky-700 border-sky-200',
                ts
            });
            pushAction({
                nature: 'story',
                type: 'created',
                label: 'Created Story',
                summary: `Created ${story.type || 'User Story'} #${story.id}`,
                actor: story.assignedTo !== 'Unassigned' ? story.assignedTo : '',
                target: `Story #${story.id}`,
                icon: '🆕',
                badgeClass: 'bg-sky-100 text-sky-700 border-sky-200',
                ts,
                verified: true
            });
        }

        const activatedKey = this.getLocalDateKey(story.activatedDate);
        if (this.isDateKeyInRange(activatedKey, fromKey, toKey)) {
            const ts = considerTs(story.activatedDate);
            events.push({
                type: 'activated',
                label: 'Activated',
                icon: '🚀',
                badgeClass: 'bg-indigo-100 text-indigo-700 border-indigo-200',
                ts
            });
            pushAction({
                nature: 'state',
                type: 'activated',
                label: 'Activated',
                summary: `Started work (Story activated)`,
                actor: story.assignedTo !== 'Unassigned' ? story.assignedTo : '',
                target: `Story #${story.id}`,
                icon: '🚀',
                badgeClass: 'bg-indigo-100 text-indigo-700 border-indigo-200',
                ts,
                verified: true
            });
        }

        // State transitions from Azure workItemHistory (exact actor + transition!)
        const rawHistory = (typeof db !== 'undefined' && db.workItemHistory && db.workItemHistory[story.id]) || [];
        const historyInRange = rawHistory.filter(h => this.isDateKeyInRange(this.getLocalDateKey(h.changedDate), fromKey, toKey));
        let hasResolvedEvent = false;
        let hasTestedEvent = false;
        let hasActivatedHistory = false;
        historyInRange.forEach(h => {
            const oldSt = String(h.oldState || 'New').trim();
            const newSt = String(h.newState || '').trim();
            const lower = newSt.toLowerCase();
            const ts = considerTs(h.changedDate);
            const actor = cleanActor(h.changedBy) || (story.assignedTo !== 'Unassigned' ? story.assignedTo : '');
            if (lower === 'active') {
                hasActivatedHistory = true;
                if (!events.some(e => e.type === 'activated')) {
                    events.push({
                        type: 'activated',
                        label: `→ Active`,
                        icon: '🚀',
                        badgeClass: 'bg-indigo-100 text-indigo-700 border-indigo-200',
                        detail: `${oldSt} → ${newSt}`,
                        ts
                    });
                }
                pushAction({
                    nature: 'state',
                    type: 'activated',
                    label: `${oldSt} → Active`,
                    summary: `Moved state: ${oldSt} → ${newSt}`,
                    actor,
                    target: `Story #${story.id}`,
                    icon: '🚀',
                    badgeClass: 'bg-indigo-100 text-indigo-700 border-indigo-200',
                    ts,
                    verified: true
                });
            } else if (lower === 'resolved') {
                hasResolvedEvent = true;
                events.push({
                    type: 'resolved',
                    label: 'Resolved',
                    icon: '✅',
                    badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200',
                    detail: `${oldSt} → ${newSt}`,
                    ts
                });
                pushAction({
                    nature: 'state',
                    type: 'resolved',
                    label: `${oldSt} → Resolved`,
                    summary: `Moved state: ${oldSt} → ${newSt}`,
                    actor,
                    target: `Story #${story.id}`,
                    icon: '✅',
                    badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200',
                    ts,
                    verified: true
                });
            } else if (lower === 'tested' || lower === 'closed') {
                hasTestedEvent = true;
                events.push({
                    type: 'tested',
                    label: newSt,
                    icon: '🧪',
                    badgeClass: 'bg-teal-100 text-teal-700 border-teal-200',
                    detail: `${oldSt} → ${newSt}`,
                    ts
                });
                pushAction({
                    nature: 'state',
                    type: 'tested',
                    label: `${oldSt} → ${newSt}`,
                    summary: `Moved state: ${oldSt} → ${newSt}`,
                    actor: cleanActor(h.changedBy) || (story.tester !== 'Unassigned' ? story.tester : ''),
                    target: `Story #${story.id}`,
                    icon: '🧪',
                    badgeClass: 'bg-teal-100 text-teal-700 border-teal-200',
                    ts,
                    verified: true
                });
            } else if (newSt) {
                events.push({
                    type: 'state_change',
                    label: `${oldSt} → ${newSt}`,
                    icon: '🔄',
                    badgeClass: 'bg-violet-100 text-violet-700 border-violet-200',
                    ts
                });
                pushAction({
                    nature: 'state',
                    type: 'state_change',
                    label: `${oldSt} → ${newSt}`,
                    summary: `Moved state: ${oldSt} → ${newSt}`,
                    actor,
                    target: `Story #${story.id}`,
                    icon: '🔄',
                    badgeClass: 'bg-violet-100 text-violet-700 border-violet-200',
                    ts,
                    verified: true
                });
            }
        });

        // Fallback inference for Resolved/Tested if history wasn't loaded
        const storyChangedKey = this.getLocalDateKey(story.changedDate);
        const storyChangedInRange = this.isDateKeyInRange(storyChangedKey, fromKey, toKey);
        if (storyChangedInRange) {
            const stateLower = String(story.state || '').toLowerCase();
            const ts = considerTs(story.changedDate);
            if (stateLower === 'resolved' && !hasResolvedEvent) {
                hasResolvedEvent = true;
                events.push({
                    type: 'resolved',
                    label: 'Resolved',
                    icon: '✅',
                    badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200',
                    ts
                });
                pushAction({
                    nature: 'state',
                    type: 'resolved',
                    label: 'Resolved',
                    summary: `Current state is Resolved (updated today)`,
                    actor: story.assignedTo !== 'Unassigned' ? story.assignedTo : '',
                    target: `Story #${story.id}`,
                    icon: '✅',
                    badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200',
                    ts,
                    verified: false
                });
            } else if ((stateLower === 'tested' || stateLower === 'closed') && !hasTestedEvent) {
                hasTestedEvent = true;
                events.push({
                    type: 'tested',
                    label: story.state,
                    icon: '🧪',
                    badgeClass: 'bg-teal-100 text-teal-700 border-teal-200',
                    ts
                });
                pushAction({
                    nature: 'state',
                    type: 'tested',
                    label: story.state,
                    summary: `Current state is ${story.state} (updated today)`,
                    actor: story.tester !== 'Unassigned' ? story.tester : '',
                    target: `Story #${story.id}`,
                    icon: '🧪',
                    badgeClass: 'bg-teal-100 text-teal-700 border-teal-200',
                    ts,
                    verified: false
                });
            }
        }

        // Tasks touched in range — identify exact action & nature (Dev/DB vs QA/Testing)
        const tasksUpdated = [];
        let devTasksCount = 0;
        let testTasksCount = 0;
        (story.tasks || []).forEach(task => {
            const tChangedKey = this.getLocalDateKey(task['Changed Date']);
            const tCreatedKey = this.getLocalDateKey(task['Created Date']);
            const tActivatedKey = this.getLocalDateKey(task['Activated Date']);
            const tResolvedKey = this.getLocalDateKey(task['Resolved Date'] || task['CustomResolvedDate']);
            const tTestedKey = this.getLocalDateKey(task['Tested Date']);

            const cIn = this.isDateKeyInRange(tCreatedKey, fromKey, toKey);
            const aIn = this.isDateKeyInRange(tActivatedKey, fromKey, toKey);
            const rIn = this.isDateKeyInRange(tResolvedKey, fromKey, toKey);
            const teIn = this.isDateKeyInRange(tTestedKey, fromKey, toKey);
            const chIn = this.isDateKeyInRange(tChangedKey, fromKey, toKey);

            if (!(cIn || aIn || rIn || teIn || chIn)) return;

            tasksUpdated.push(task);
            const activity = String(task['Activity'] || '').trim();
            const actLower = activity.toLowerCase();
            const isTestTask = actLower === 'testing' || actLower === 'preparation';
            const nature = isTestTask ? 'task_test' : 'task_dev';
            if (isTestTask) testTasksCount++;
            else devTasksCount++;

            const tState = String(task['State'] || '').trim();
            const tTitle = String(task['Title'] || 'Task').trim();
            const tActor = cleanActor(task['Assigned To']) || (isTestTask ? (story.tester !== 'Unassigned' ? story.tester : '') : (story.assignedTo !== 'Unassigned' ? story.assignedTo : ''));
            const tTs = considerTs(task['Changed Date'] || task['Tested Date'] || task['Resolved Date'] || task['CustomResolvedDate'] || task['Activated Date'] || task['Created Date']);

            // Determine the most meaningful verb for the action taken on this task
            let verb = 'Updated';
            let icon = isTestTask ? '🧪' : '🔧';
            let badgeClass = isTestTask ? 'bg-teal-100 text-teal-800 border-teal-200' : 'bg-blue-100 text-blue-800 border-blue-200';
            if (teIn) {
                verb = 'Tested';
                icon = '🧪';
                badgeClass = 'bg-teal-100 text-teal-800 border-teal-200';
            } else if (rIn || tState.toLowerCase() === 'closed' || tState.toLowerCase() === 'resolved') {
                verb = tState.toLowerCase() === 'closed' ? 'Completed' : 'Resolved';
                icon = '✅';
                badgeClass = 'bg-emerald-100 text-emerald-800 border-emerald-200';
            } else if (aIn) {
                verb = 'Started';
                icon = '🚀';
                badgeClass = 'bg-indigo-100 text-indigo-800 border-indigo-200';
            } else if (cIn) {
                verb = 'Created';
                icon = '🆕';
                badgeClass = 'bg-sky-100 text-sky-800 border-sky-200';
            }

            const actLabel = activity ? `${activity} Task` : 'Task';
            pushAction({
                nature,
                type: 'task',
                label: `${verb} ${actLabel}`,
                summary: `${verb} ${actLabel}: ${tTitle}${tState ? ` [${tState}]` : ''}`,
                actor: tActor,
                target: `Task #${task['ID'] || ''}`,
                icon,
                badgeClass,
                ts: tTs,
                verified: true
            });
        });

        if (tasksUpdated.length > 0) {
            events.push({
                type: 'task',
                label: `${tasksUpdated.length} Task${tasksUpdated.length > 1 ? 's' : ''}`,
                icon: '🔧',
                badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
                ts: latestTs
            });
        }

        // Bugs touched in range
        const bugsUpdated = [];
        (story.bugs || []).forEach(bug => {
            const bChangedKey = this.getLocalDateKey(bug['Changed Date']);
            const bCreatedKey = this.getLocalDateKey(bug['Created Date']);
            const bActivatedKey = this.getLocalDateKey(bug['Activated Date']);
            const bResolvedKey = this.getLocalDateKey(bug['Resolved Date'] || bug['CustomResolvedDate']);
            const bTestedKey = this.getLocalDateKey(bug['Tested Date']);

            const cIn = this.isDateKeyInRange(bCreatedKey, fromKey, toKey);
            const aIn = this.isDateKeyInRange(bActivatedKey, fromKey, toKey);
            const rIn = this.isDateKeyInRange(bResolvedKey, fromKey, toKey);
            const teIn = this.isDateKeyInRange(bTestedKey, fromKey, toKey);
            const chIn = this.isDateKeyInRange(bChangedKey, fromKey, toKey);

            if (!(cIn || aIn || rIn || teIn || chIn)) return;
            bugsUpdated.push(bug);

            const bState = String(bug['State'] || '').trim();
            const bTitle = String(bug['Title'] || 'Bug').trim();
            const bActor = cleanActor(bug['Assigned To']) || (story.assignedTo !== 'Unassigned' ? story.assignedTo : '');
            const bTs = considerTs(bug['Changed Date'] || bug['Tested Date'] || bug['Resolved Date'] || bug['CustomResolvedDate'] || bug['Activated Date'] || bug['Created Date']);
            let verb = 'Updated';
            if (cIn) verb = 'Reported';
            else if (teIn) verb = 'Verified';
            else if (rIn || bState.toLowerCase() === 'resolved') verb = 'Fixed/Resolved';
            else if (aIn) verb = 'Started Fixing';

            pushAction({
                nature: 'bug',
                type: 'bug',
                label: `${verb} Bug`,
                summary: `${verb} Bug: ${bTitle}${bState ? ` [${bState}]` : ''}`,
                actor: bActor,
                target: `Bug #${bug['ID'] || ''}`,
                icon: '🐞',
                badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
                ts: bTs,
                verified: true
            });
        });

        if (bugsUpdated.length > 0) {
            events.push({
                type: 'bug',
                label: `${bugsUpdated.length} Bug${bugsUpdated.length > 1 ? 's' : ''}`,
                icon: '🐞',
                badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
                ts: latestTs
            });
        }

        // Pull Requests touched in range (opened vs completed/merged vs abandoned)
        const allPRs = Array.isArray(story.pullRequests) ? story.pullRequests : [];
        const activePrCount = allPRs.filter(pr => pr && pr.status === 'active').length;
        const prsTouched = allPRs.filter(pr => {
            if (!pr) return false;
            const cKey = this.getLocalDateKey(pr.creationDate);
            const clKey = this.getLocalDateKey(pr.closedDate);
            const createdIn = this.isDateKeyInRange(cKey, fromKey, toKey);
            const closedIn = this.isDateKeyInRange(clKey, fromKey, toKey);
            if (!createdIn && !closedIn) return false;

            const repo = pr.repository ? ` (${pr.repository})` : '';
            const prTitle = pr.title || `PR #${pr.id}`;
            if (closedIn) {
                const isAbandoned = String(pr.status || '').toLowerCase() === 'abandoned';
                const pTs = considerTs(pr.closedDate);
                pushAction({
                    nature: 'pr',
                    type: 'pr',
                    label: isAbandoned ? 'PR Abandoned' : 'PR Merged/Completed',
                    summary: `${isAbandoned ? 'Abandoned' : 'Completed'} PR${repo}: ${prTitle}`,
                    actor: cleanActor(pr.createdBy),
                    target: `PR #${pr.id || ''}`,
                    icon: isAbandoned ? '🚫' : '🔀',
                    badgeClass: isAbandoned ? 'bg-slate-200 text-slate-700 border-slate-300' : 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200',
                    ts: pTs,
                    verified: true,
                    url: pr.url || null
                });
            }
            if (createdIn) {
                const pTs = considerTs(pr.creationDate);
                pushAction({
                    nature: 'pr',
                    type: 'pr',
                    label: 'PR Opened',
                    summary: `Opened PR${repo}: ${prTitle}`,
                    actor: cleanActor(pr.createdBy),
                    target: `PR #${pr.id || ''}`,
                    icon: '🔀',
                    badgeClass: 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200',
                    ts: pTs,
                    verified: true,
                    url: pr.url || null
                });
            }
            return true;
        });

        if (prsTouched.length > 0) {
            events.push({
                type: 'pr',
                label: `${prsTouched.length} PR${prsTouched.length > 1 ? 's' : ''}`,
                icon: '🔀',
                badgeClass: 'bg-fuchsia-100 text-fuchsia-700 border-fuchsia-200',
                ts: latestTs
            });
        }

        const hasActivity = storyChangedInRange || events.length > 0 || tasksUpdated.length > 0 || bugsUpdated.length > 0 || prsTouched.length > 0;
        if (!hasActivity) return null;

        // If the story itself was changed today without any more specific story-level event, record it explicitly
        if (actions.length === 0 && storyChangedInRange) {
            const ts = considerTs(story.changedDate);
            events.push({
                type: 'updated',
                label: 'Story Updated',
                icon: '📝',
                badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
                ts
            });
            pushAction({
                nature: 'story',
                type: 'updated',
                label: 'Story Updated',
                summary: `Fields or metadata updated on Story #${story.id} [${story.state}]`,
                actor: story.assignedTo !== 'Unassigned' ? story.assignedTo : '',
                target: `Story #${story.id}`,
                icon: '📝',
                badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                ts,
                verified: false
            });
        } else if (storyChangedInRange && !hasActivatedHistory && !hasResolvedEvent && !hasTestedEvent && !actions.some(a => a.nature === 'story')) {
            // Story changed date is today alongside child task/PR updates
            considerTs(story.changedDate);
        }

        // Sort actions newest first
        actions.sort((a, b) => (b.ts || 0) - (a.ts || 0));

        const natures = [...new Set(actions.map(a => a.nature))];
        const actors = [...new Set(actions.map(a => a.actor).filter(Boolean))];

        const isDelayed = !!(
            story.calc &&
            story.calc.finalEnd instanceof Date &&
            new Date() > story.calc.finalEnd &&
            !['Tested', 'Closed'].includes(story.state)
        );

        const movedForward = hasResolvedEvent || hasTestedEvent;
        const newlyStarted = events.some(e => e.type === 'created' || e.type === 'activated');

        return {
            story,
            latestTs,
            events,
            actions,
            natures,
            actors,
            eventTypes: [...new Set(events.map(e => e.type))],
            tasksUpdated,
            bugsUpdated,
            devTasksCount,
            testTasksCount,
            prsTouched,
            activePrCount,
            historyInRange,
            isDelayed,
            movedForward,
            newlyStarted
        };
    },
    getDailyActivityEntries(fromKey, toKey) {
        const nonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
        const entries = [];
        nonBacklog.forEach(story => {
            const entry = this.analyzeStoryActivityInRange(story, fromKey, toKey);
            if (entry) entries.push(entry);
        });
        entries.sort((a, b) => (b.latestTs || 0) - (a.latestTs || 0));
        return entries;
    },
    filterDailyActivityEntries(entries) {
        const st = this.getDailyActivityState();
        const q = (st.search || '').trim().toLowerCase();
        return entries.filter(entry => {
            const s = entry.story;
            if (st.status !== 'all' && s.state !== st.status) return false;
            if (st.branch !== 'all' && (s.branch || 'N/A') !== st.branch) return false;
            if (st.area !== 'all' && (s.area || 'General') !== st.area) return false;
            if (st.customer !== 'all' && (s.customer || 'General') !== st.customer) return false;
            if (st.owner !== 'all' && s.assignedTo !== st.owner && s.tester !== st.owner && !(entry.actors || []).includes(st.owner)) return false;
            if (st.eventType !== 'all' && !entry.eventTypes.includes(st.eventType)) return false;
            if (st.nature !== 'all' && !(entry.natures || []).includes(st.nature)) return false;
            if (st.onlyDelayed && !entry.isDelayed) return false;
            if (q) {
                const actionText = (entry.actions || []).map(a => `${a.summary} ${a.actor} ${a.target} ${a.label}`).join(' ');
                const hay = `#${s.id} ${s.id} ${s.title || ''} ${s.assignedTo || ''} ${s.tester || ''} ${s.branch || ''} ${s.area || ''} ${s.customer || ''} ${actionText}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    },
    renderDailyActivity() {
        const container = document.getElementById('daily-activity-container');
        if (!container) return;

        const st = this.getDailyActivityState();
        const range = this.getDailyActivityRange();
        const allEntries = this.getDailyActivityEntries(range.fromKey, range.toKey);
        const prevEntries = this.getDailyActivityEntries(range.prevFromKey, range.prevToKey);
        const filteredEntries = this.filterDailyActivityEntries(allEntries);

        // Save last entries for Copy Summary / Export without recomputing unnecessarily
        this._lastDailyRange = range;
        this._lastDailyEntries = allEntries;
        this._lastDailyFiltered = filteredEntries;

        // Build 7-day strip ending today
        const last7Days = [];
        for (let i = 6; i >= 0; i--) {
            const dk = this.shiftLocalDateKey(range.todayKey, -i);
            const [y, m, d] = dk.split('-').map(Number);
            const dt = new Date(y, m - 1, d);
            const count = this.getDailyActivityEntries(dk, dk).length;
            last7Days.push({
                dateKey: dk,
                dayName: dt.toLocaleDateString('en-US', { weekday: 'short' }),
                dayNum: dt.getDate(),
                count,
                isToday: dk === range.todayKey,
                isSelected: dk >= range.fromKey && dk <= range.toKey
            });
        }

        const multiDay = range.fromKey !== range.toKey;
        const activeFilterCount = [
            st.status !== 'all',
            st.branch !== 'all',
            st.area !== 'all',
            st.customer !== 'all',
            st.owner !== 'all',
            st.eventType !== 'all',
            st.nature !== 'all',
            st.onlyDelayed,
            !!(st.search || '').trim()
        ].filter(Boolean).length;

        let html = '';
        html += this.renderDailyControlsBar(st, range, last7Days);

        if (allEntries.length === 0) {
            html += `
                <div class="bg-white p-12 rounded-2xl border-2 border-dashed border-slate-200 text-center">
                    <div class="text-4xl mb-3">📭</div>
                    <div class="text-slate-600 font-bold text-base">No activity recorded for ${escapeHtml(range.label)}</div>
                    <p class="text-slate-400 text-xs mt-1">Try selecting a wider range like <strong>Last 3 Days</strong> or clicking an active day in the 7-day strip above.</p>
                </div>`;
            container.innerHTML = html;
            return;
        }

        html += this.renderDailyHighlightsBanner(allEntries, range);
        html += this.renderDailyActivitySummary(allEntries, filteredEntries, prevEntries, st);
        html += this.renderDailyFilterBar(allEntries, filteredEntries, st, activeFilterCount);

        if (filteredEntries.length === 0) {
            html += `
                <div class="bg-white p-10 rounded-2xl border border-slate-200 text-center">
                    <div class="text-3xl mb-2">🔍</div>
                    <div class="text-slate-600 font-bold">No items match your current filters</div>
                    <button onclick="ui.clearDailyActivityFilters()" class="mt-3 px-4 py-1.5 rounded-lg bg-google-blue text-white text-xs font-bold hover:opacity-90">Clear all filters</button>
                </div>`;
            container.innerHTML = html;
            return;
        }

        if (st.view === 'timeline') {
            html += this.renderDailyTimelineView(filteredEntries, multiDay);
        } else if (st.view === 'standup') {
            html += this.renderDailyStandupView(filteredEntries, multiDay);
        } else {
            html += this.renderDailyGroupedView(filteredEntries, multiDay, st);
        }

        container.innerHTML = html;
    },
    renderDailyControlsBar(st, range, last7Days) {
        const maxCount = Math.max(1, ...last7Days.map(d => d.count));
        const presets = [
            { id: 'today', label: 'Today' },
            { id: 'yesterday', label: 'Yesterday' },
            { id: 'last3', label: 'Last 3 Days' },
            { id: 'last7', label: 'Last 7 Days' }
        ];
        const views = [
            { id: 'timeline', icon: '⚡', label: 'Action Feed' },
            { id: 'standup', icon: '👥', label: 'By Person' },
            { id: 'grouped', icon: '🗂️', label: 'Grouped' }
        ];

        return `
        <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-4">
            <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <!-- Date Presets + Custom Date Range -->
                <div class="flex flex-wrap items-center gap-2">
                    <div class="inline-flex bg-slate-100 p-1 rounded-xl gap-1">
                        ${presets.map(p => `
                            <button onclick="ui.setDailyActivityPreset('${p.id}')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${st.preset === p.id ? 'bg-google-blue text-white shadow-sm' : 'text-slate-600 hover:bg-white'}">
                                ${p.label}
                            </button>
                        `).join('')}
                    </div>
                    <div class="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2 py-1">
                        <input id="daily-date-from" type="date" value="${escapeHtml(range.fromKey)}" onchange="ui.updateDailyActivityDateRange()" class="bg-transparent text-xs font-semibold text-slate-700 outline-none cursor-pointer">
                        <span class="text-slate-300 text-xs">→</span>
                        <input id="daily-date-to" type="date" value="${escapeHtml(range.toKey)}" onchange="ui.updateDailyActivityDateRange()" class="bg-transparent text-xs font-semibold text-slate-700 outline-none cursor-pointer">
                    </div>
                </div>

                <!-- View Switcher -->
                <div class="inline-flex bg-slate-100 p-1 rounded-xl gap-1 self-start lg:self-auto">
                    ${views.map(v => `
                        <button onclick="ui.setDailyActivityView('${v.id}')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${st.view === v.id ? 'bg-white text-google-blue shadow-sm' : 'text-slate-600 hover:text-slate-900'}">
                            <span>${v.icon}</span><span>${v.label}</span>
                        </button>
                    `).join('')}
                </div>
            </div>

            <!-- Interactive 7-Day Activity Strip -->
            <div class="border-t border-slate-100 pt-3">
                <div class="flex items-center justify-between mb-2">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">7-Day Activity Pulse (click any day to jump)</span>
                    <span class="text-[10px] font-semibold text-slate-500">${escapeHtml(range.label)}</span>
                </div>
                <div class="grid grid-cols-7 gap-2 items-end">
                    ${last7Days.map(d => {
                        const barH = d.count === 0 ? 6 : Math.max(16, Math.round((d.count / maxCount) * 44));
                        const barColor = d.isSelected ? 'bg-google-blue' : (d.count > 0 ? 'bg-blue-200 group-hover:bg-blue-400' : 'bg-slate-200');
                        return `
                        <button onclick="ui.selectDailyActivityDate('${d.dateKey}')" title="${d.dateKey}: ${d.count} stories" class="group flex flex-col items-center gap-1 p-1.5 rounded-xl transition-all ${d.isSelected ? 'bg-blue-50 ring-1 ring-google-blue/40' : 'hover:bg-slate-50'}">
                            <span class="text-[10px] font-black ${d.isSelected ? 'text-google-blue' : 'text-slate-600'}">${d.count}</span>
                            <div class="w-full max-w-[36px] h-[46px] flex items-end justify-center">
                                <div class="w-full rounded-t-md transition-all ${barColor}" style="height:${barH}px"></div>
                            </div>
                            <div class="text-[9px] font-bold ${d.isToday ? 'text-google-blue' : 'text-slate-400'}">${d.dayName} ${d.dayNum}</div>
                        </button>`;
                    }).join('')}
                </div>
            </div>
        </div>`;
    },
    renderDailyHighlightsBanner(entries, range) {
        const areaCounts = {};
        let delayedCount = 0;
        let movedCount = 0;
        let prCount = 0;
        let taskCount = 0;
        entries.forEach(e => {
            const area = e.story.area || 'General';
            areaCounts[area] = (areaCounts[area] || 0) + 1;
            if (e.isDelayed) delayedCount++;
            if (e.movedForward) movedCount++;
            prCount += e.prsTouched.length;
            taskCount += e.tasksUpdated.length;
        });
        const topArea = Object.entries(areaCounts).sort((a, b) => b[1] - a[1])[0];
        const parts = [];
        if (topArea) parts.push(`🔥 Most active area: <strong>${escapeHtml(topArea[0])}</strong> (${topArea[1]})`);
        if (movedCount > 0) parts.push(`✅ <strong>${movedCount}</strong> moved to Resolved/Tested`);
        if (taskCount > 0) parts.push(`🔧 <strong>${taskCount}</strong> tasks updated`);
        if (prCount > 0) parts.push(`🔀 <strong>${prCount}</strong> PRs touched`);
        if (delayedCount > 0) parts.push(`⚠️ <strong class="text-red-600">${delayedCount} delayed</strong> stor${delayedCount > 1 ? 'ies' : 'y'} touched`);

        if (parts.length === 0) return '';
        return `
        <div class="bg-slate-900 text-slate-100 px-4 py-2.5 rounded-xl flex flex-wrap items-center gap-x-4 gap-y-1 text-xs shadow-sm">
            <span class="text-[10px] font-black uppercase tracking-widest text-amber-300">Highlights</span>
            <span class="flex flex-wrap items-center gap-x-3 gap-y-1">${parts.join('<span class="text-slate-600">•</span>')}</span>
        </div>`;
    },
    renderDeltaBadge(curr, prev) {
        const diff = curr - prev;
        if (diff === 0) return `<span class="text-[10px] font-bold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-full">= vs prev</span>`;
        if (diff > 0) return `<span class="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-full">+${diff} ▲</span>`;
        return `<span class="text-[10px] font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded-full">${diff} ▼</span>`;
    },
    renderDailyActivitySummary(allEntries, filteredEntries, prevEntries, st) {
        const total = allEntries.length;
        const prevTotal = prevEntries.length;

        const movedForward = allEntries.filter(e => e.movedForward).length;
        const prevMovedForward = prevEntries.filter(e => e.movedForward).length;

        const newlyStarted = allEntries.filter(e => e.newlyStarted).length;
        const prevNewlyStarted = prevEntries.filter(e => e.newlyStarted).length;

        const devTasks = allEntries.reduce((s, e) => s + e.devTasksCount, 0);
        const testTasks = allEntries.reduce((s, e) => s + e.testTasksCount, 0);
        const totalTasks = devTasks + testTasks;
        const prevTotalTasks = prevEntries.reduce((s, e) => s + e.devTasksCount + e.testTasksCount, 0);

        const delayedTouched = allEntries.filter(e => e.isDelayed).length;
        const prevDelayed = prevEntries.filter(e => e.isDelayed).length;

        const states = allEntries.reduce((acc, e) => { acc[e.story.state] = (acc[e.story.state] || 0) + 1; return acc; }, {});
        const branchStatsMap = {};
        const areaStatsMap = {};
        allEntries.forEach(e => {
            const b = e.story.branch || 'N/A';
            const a = e.story.area || 'General';
            branchStatsMap[b] = (branchStatsMap[b] || 0) + 1;
            areaStatsMap[a] = (areaStatsMap[a] || 0) + 1;
        });
        const branchStats = Object.entries(branchStatsMap).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
        const areaStats = Object.entries(areaStatsMap).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);

        const visibleBranches = st.showAllBranches ? branchStats : branchStats.slice(0, 6);
        const visibleAreas = st.showAllAreas ? areaStats : areaStats.slice(0, 6);

        const natureCounts = { state: 0, task_dev: 0, task_test: 0, bug: 0, pr: 0, story: 0 };
        let totalActions = 0;
        allEntries.forEach(e => {
            (e.actions || []).forEach(a => {
                totalActions++;
                natureCounts[a.nature] = (natureCounts[a.nature] || 0) + 1;
            });
        });
        const natureEntries = Object.entries(natureCounts).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);

        return `
        <!-- Action Nature Breakdown (What kind of actions happened today) -->
        ${natureEntries.length > 0 ? `
        <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Action Nature Breakdown — ${totalActions} total actions (click to filter)</span>
                ${st.nature !== 'all' ? `<button onclick="ui.setDailyActivityFilter('nature', 'all')" class="text-[10px] font-bold text-google-blue hover:underline">Reset nature</button>` : ''}
            </div>
            <div class="w-full h-2.5 rounded-full overflow-hidden flex bg-slate-100 mb-3">
                ${natureEntries.map(([nature, count]) => {
                    const meta = this.getDailyNatureMeta(nature);
                    const pct = totalActions > 0 ? (count / totalActions) * 100 : 0;
                    return `<div class="${meta.barClass} h-full transition-all" style="width:${pct}%" title="${escapeHtml(meta.label)}: ${count} (${Math.round(pct)}%)"></div>`;
                }).join('')}
            </div>
            <div class="flex flex-wrap gap-2">
                ${natureEntries.map(([nature, count]) => {
                    const meta = this.getDailyNatureMeta(nature);
                    const active = st.nature === nature;
                    const pct = totalActions > 0 ? Math.round((count / totalActions) * 100) : 0;
                    return `
                    <button onclick="ui.setDailyActivityFilter('nature', '${nature}')" class="px-3 py-1.5 rounded-xl border text-xs font-bold transition-all flex items-center gap-1.5 ${active ? 'bg-slate-900 text-white border-slate-900 shadow-sm' : `${meta.chipClass} hover:opacity-90`}">
                        <span>${meta.icon}</span>
                        <span>${escapeHtml(meta.label)}</span>
                        <span class="px-1.5 py-0.5 rounded-full text-[10px] font-black ${active ? 'bg-white/20 text-white' : 'bg-white/80 text-slate-700'}">${count} (${pct}%)</span>
                    </button>`;
                }).join('')}
            </div>
        </div>` : ''}

        <!-- KPI Cards -->
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
            <div class="bg-gradient-to-br from-blue-50 to-blue-100 p-4 rounded-2xl border border-blue-200 shadow-sm">
                <div class="flex items-center justify-between">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-blue-700">Active Stories</span>
                    ${this.renderDeltaBadge(total, prevTotal)}
                </div>
                <div class="text-3xl font-black text-slate-900 mt-1.5">${total}</div>
                <div class="text-[10px] text-blue-700/80 mt-1 font-medium">${filteredEntries.length !== total ? `${filteredEntries.length} shown after filters` : 'All matching criteria'}</div>
            </div>

            <button onclick="ui.setDailyActivityFilter('eventType', '${st.eventType === 'resolved' ? 'all' : 'resolved'}')" class="text-left bg-white p-4 rounded-2xl border ${st.eventType === 'resolved' ? 'border-emerald-400 ring-2 ring-emerald-200' : 'border-slate-200'} hover:border-emerald-300 transition-all shadow-sm">
                <div class="flex items-center justify-between">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Moved Forward</span>
                    ${this.renderDeltaBadge(movedForward, prevMovedForward)}
                </div>
                <div class="text-3xl font-black text-emerald-600 mt-1.5">${movedForward}</div>
                <div class="text-[10px] text-slate-400 mt-1">Resolved / Tested</div>
            </button>

            <button onclick="ui.setDailyActivityFilter('eventType', '${st.eventType === 'activated' ? 'all' : 'activated'}')" class="text-left bg-white p-4 rounded-2xl border ${st.eventType === 'activated' ? 'border-indigo-400 ring-2 ring-indigo-200' : 'border-slate-200'} hover:border-indigo-300 transition-all shadow-sm">
                <div class="flex items-center justify-between">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-indigo-700">Started</span>
                    ${this.renderDeltaBadge(newlyStarted, prevNewlyStarted)}
                </div>
                <div class="text-3xl font-black text-indigo-600 mt-1.5">${newlyStarted}</div>
                <div class="text-[10px] text-slate-400 mt-1">Created / Activated</div>
            </button>

            <button onclick="ui.setDailyActivityFilter('eventType', '${st.eventType === 'task' ? 'all' : 'task'}')" class="text-left bg-white p-4 rounded-2xl border ${st.eventType === 'task' ? 'border-amber-400 ring-2 ring-amber-200' : 'border-slate-200'} hover:border-amber-300 transition-all shadow-sm">
                <div class="flex items-center justify-between">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-amber-700">Tasks Touched</span>
                    ${this.renderDeltaBadge(totalTasks, prevTotalTasks)}
                </div>
                <div class="text-3xl font-black text-amber-600 mt-1.5">${totalTasks}</div>
                <div class="text-[10px] text-slate-500 mt-1 font-medium">Dev: ${devTasks} • Test: ${testTasks}</div>
            </button>

            <button onclick="ui.setDailyActivityFilter('onlyDelayed')" class="text-left bg-white p-4 rounded-2xl border ${st.onlyDelayed ? 'border-red-400 ring-2 ring-red-200 bg-red-50/40' : 'border-slate-200'} hover:border-red-300 transition-all shadow-sm col-span-2 md:col-span-1">
                <div class="flex items-center justify-between">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-red-600">Delayed Touched</span>
                    ${this.renderDeltaBadge(delayedTouched, prevDelayed)}
                </div>
                <div class="text-3xl font-black text-red-600 mt-1.5">${delayedTouched}</div>
                <div class="text-[10px] text-slate-400 mt-1">${st.onlyDelayed ? 'Filtering delayed only' : 'Click to filter delayed'}</div>
            </button>
        </div>

        <!-- Status Breakdown (Clickable Cross-Filter) -->
        <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
            <div class="flex items-center justify-between mb-2.5">
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Status Breakdown (click to filter)</span>
                ${st.status !== 'all' ? `<button onclick="ui.setDailyActivityFilter('status', 'all')" class="text-[10px] font-bold text-google-blue hover:underline">Reset status</button>` : ''}
            </div>
            <div class="flex flex-wrap gap-2">
                ${Object.entries(states).sort((a, b) => b[1] - a[1]).map(([state, count]) => {
                    const active = st.status === state;
                    return `
                    <button onclick="ui.setDailyActivityFilter('status', '${escapeHtml(state).replace(/'/g, "\\'")}')" class="px-3 py-2 rounded-xl border transition-all flex items-center gap-2 ${active ? 'bg-google-blue text-white border-google-blue shadow-sm' : 'bg-slate-50 border-slate-200 hover:border-google-blue text-slate-700'}">
                        <span class="text-[11px] font-bold">${escapeHtml(state)}</span>
                        <span class="text-xs font-black px-1.5 py-0.5 rounded-full ${active ? 'bg-white/25 text-white' : 'bg-white text-google-blue border border-slate-100'}">${count}</span>
                    </button>`;
                }).join('')}
            </div>
        </div>

        <!-- Interactive Branches & Areas Summary -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <div class="text-[10px] text-google-blue font-bold uppercase mb-3 flex items-center justify-between">
                    <span>📊 Branches Summary (${branchStats.length})</span>
                    ${branchStats.length > 6 ? `<button onclick="ui.toggleDailySummaryExpand('branches')" class="text-[10px] font-bold hover:underline">${st.showAllBranches ? 'Show top 6' : `Show all (${branchStats.length})`}</button>` : ''}
                </div>
                <div class="space-y-2.5">
                    ${visibleBranches.map(branch => {
                        const width = total > 0 ? Math.round((branch.count / total) * 100) : 0;
                        const active = st.branch === branch.name;
                        const safeBranch = escapeHtml(branch.name).replace(/'/g, "\\'");
                        return `
                        <button onclick="ui.setDailyActivityFilter('branch', '${safeBranch}')" class="w-full text-left group p-1.5 -mx-1.5 rounded-lg transition-all ${active ? 'bg-blue-50 ring-1 ring-google-blue/40' : 'hover:bg-slate-50'}">
                            <div class="flex justify-between text-[11px] mb-1 font-bold ${active ? 'text-google-blue' : 'text-slate-700'}">
                                <span class="truncate pr-2">${escapeHtml(branch.name)}</span>
                                <span>${branch.count} <span class="text-slate-400 font-normal">(${width}%)</span></span>
                            </div>
                            <div class="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                                <div class="${active ? 'bg-google-blue' : 'bg-blue-400 group-hover:bg-google-blue'} h-full rounded-full transition-all" style="width:${width}%"></div>
                            </div>
                        </button>`;
                    }).join('')}
                </div>
            </div>

            <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <div class="text-[10px] text-purple-600 font-bold uppercase mb-3 flex items-center justify-between">
                    <span>📂 Areas Summary (${areaStats.length})</span>
                    ${areaStats.length > 6 ? `<button onclick="ui.toggleDailySummaryExpand('areas')" class="text-[10px] font-bold hover:underline">${st.showAllAreas ? 'Show top 6' : `Show all (${areaStats.length})`}</button>` : ''}
                </div>
                <div class="space-y-2.5">
                    ${visibleAreas.map(area => {
                        const width = total > 0 ? Math.round((area.count / total) * 100) : 0;
                        const active = st.area === area.name;
                        const safeArea = escapeHtml(area.name).replace(/'/g, "\\'");
                        return `
                        <button onclick="ui.setDailyActivityFilter('area', '${safeArea}')" class="w-full text-left group p-1.5 -mx-1.5 rounded-lg transition-all ${active ? 'bg-purple-50 ring-1 ring-purple-400/50' : 'hover:bg-slate-50'}">
                            <div class="flex justify-between text-[11px] mb-1 font-bold ${active ? 'text-purple-700' : 'text-slate-700'}">
                                <span class="truncate pr-2">${escapeHtml(area.name)}</span>
                                <span>${area.count} <span class="text-slate-400 font-normal">(${width}%)</span></span>
                            </div>
                            <div class="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                                <div class="${active ? 'bg-purple-600' : 'bg-purple-400 group-hover:bg-purple-600'} h-full rounded-full transition-all" style="width:${width}%"></div>
                            </div>
                        </button>`;
                    }).join('')}
                </div>
            </div>
        </div>`;
    },
    renderDailyFilterBar(allEntries, filteredEntries, st, activeFilterCount) {
        const owners = [...new Set(allEntries.flatMap(e => [e.story.assignedTo, e.story.tester, ...(e.actors || [])]).filter(n => n && n !== 'Unassigned'))].sort();
        const customers = [...new Set(allEntries.map(e => e.story.customer || 'General'))].sort();
        const natures = [
            { id: 'all', label: 'All Action Natures' },
            { id: 'state', label: '🔄 State Change' },
            { id: 'task_dev', label: '💻 Dev Work' },
            { id: 'task_test', label: '🧪 QA / Testing' },
            { id: 'bug', label: '🐞 Bug Action' },
            { id: 'pr', label: '🔀 Code / PR' },
            { id: 'story', label: '📝 Story Update' }
        ];
        const eventTypes = [
            { id: 'all', label: 'All Events' },
            { id: 'created', label: '🆕 Created' },
            { id: 'activated', label: '🚀 Activated' },
            { id: 'resolved', label: '✅ Resolved' },
            { id: 'tested', label: '🧪 Tested / Closed' },
            { id: 'state_change', label: '🔄 State Changed' },
            { id: 'task', label: '🔧 Tasks Updated' },
            { id: 'bug', label: '🐞 Bugs Touched' },
            { id: 'pr', label: '🔀 PR Activity' }
        ];

        return `
        <div class="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap items-center gap-2.5">
            <div class="relative flex-1 min-w-[200px]">
                <input
                    id="daily-search-input"
                    type="text"
                    value="${escapeHtml(st.search)}"
                    oninput="ui._dailySearchDebounced(this.value)"
                    placeholder="Search #ID, title, action, person..."
                    class="w-full pl-3 pr-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:border-google-blue outline-none"
                >
            </div>
            <select onchange="ui.setDailyActivityFilter('nature', this.value)" class="form-input form-input-sm w-auto text-xs">
                ${natures.map(n => `<option value="${n.id}" ${st.nature === n.id ? 'selected' : ''}>${n.label}</option>`).join('')}
            </select>
            <select onchange="ui.setDailyActivityFilter('eventType', this.value)" class="form-input form-input-sm w-auto text-xs">
                ${eventTypes.map(ev => `<option value="${ev.id}" ${st.eventType === ev.id ? 'selected' : ''}>${ev.label}</option>`).join('')}
            </select>
            <select onchange="ui.setDailyActivityFilter('owner', this.value)" class="form-input form-input-sm w-auto text-xs">
                <option value="all" ${st.owner === 'all' ? 'selected' : ''}>All Owners</option>
                ${owners.map(o => `<option value="${escapeHtml(o)}" ${st.owner === o ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}
            </select>
            <select onchange="ui.setDailyActivityFilter('customer', this.value)" class="form-input form-input-sm w-auto text-xs">
                <option value="all" ${st.customer === 'all' ? 'selected' : ''}>All Customers</option>
                ${customers.map(c => `<option value="${escapeHtml(c)}" ${st.customer === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
            </select>
            <button onclick="ui.setDailyActivityFilter('onlyDelayed')" class="px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${st.onlyDelayed ? 'bg-red-600 text-white border-red-600' : 'bg-white text-slate-600 border-slate-200 hover:border-red-300'}">
                ⚠️ Delayed Only
            </button>
            ${activeFilterCount > 0 ? `
                <button onclick="ui.clearDailyActivityFilters()" class="px-3 py-1.5 rounded-xl text-xs font-bold text-google-blue bg-blue-50 hover:bg-blue-100 transition-all">
                    Clear (${activeFilterCount})
                </button>` : ''}
            <span class="ml-auto text-[11px] font-bold text-slate-400">Showing ${filteredEntries.length} / ${allEntries.length}</span>
        </div>`;
    },
    _dailySearchDebounced(val) {
        const st = this.getDailyActivityState();
        st.search = val;
        if (this._dailySearchTimer) clearTimeout(this._dailySearchTimer);
        this._dailySearchTimer = setTimeout(() => {
            this.renderDailyActivity();
            const input = document.getElementById('daily-search-input');
            if (input) {
                input.focus();
                input.setSelectionRange(input.value.length, input.value.length);
            }
        }, 180);
    },
    renderDailyGroupedView(entries, multiDay, st) {
        const grouped = entries.reduce((acc, entry) => {
            const s = entry.story;
            const branch = s.branch || 'N/A';
            const area = s.area || 'General';
            const customer = s.customer || 'General';
            if (!acc[branch]) acc[branch] = {};
            if (!acc[branch][area]) acc[branch][area] = {};
            if (!acc[branch][area][customer]) acc[branch][area][customer] = [];
            acc[branch][area][customer].push(entry);
            return acc;
        }, {});

        let html = `<div class="space-y-4">`;
        const branchNames = Object.keys(grouped).sort((a, b) => {
            const countA = Object.values(grouped[a]).reduce((s, area) => s + Object.values(area).reduce((cs, arr) => cs + arr.length, 0), 0);
            const countB = Object.values(grouped[b]).reduce((s, area) => s + Object.values(area).reduce((cs, arr) => cs + arr.length, 0), 0);
            return countB - countA;
        });

        branchNames.forEach(branch => {
            const branchEntries = Object.values(grouped[branch]).flatMap(area => Object.values(area).flat());
            const delayedInBranch = branchEntries.filter(e => e.isDelayed).length;
            const isCollapsed = !!st.collapsedBranches[branch];
            const safeBranch = escapeHtml(branch).replace(/'/g, "\\'");

            html += `
            <div class="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <button onclick="ui.toggleDailyBranchCollapse('${safeBranch}')" class="w-full bg-slate-50 hover:bg-slate-100 px-4 py-3 border-b border-slate-200 flex justify-between items-center transition-colors">
                    <span class="font-bold text-slate-800 text-sm flex items-center gap-2">
                        <span class="text-slate-400 text-xs">${isCollapsed ? '▶' : '▼'}</span>
                        <span>🌿 ${escapeHtml(branch)}</span>
                    </span>
                    <div class="flex items-center gap-2">
                        ${delayedInBranch > 0 ? `<span class="bg-red-100 text-red-700 text-[10px] px-2 py-0.5 rounded-full font-bold">⚠️ ${delayedInBranch} Delayed</span>` : ''}
                        <span class="bg-google-blue text-white text-[10px] px-2.5 py-0.5 rounded-full font-bold">${branchEntries.length}</span>
                    </div>
                </button>`;

            if (!isCollapsed) {
                html += `<div class="p-4 space-y-5">`;
                for (const area in grouped[branch]) {
                    const areaCount = Object.values(grouped[branch][area]).reduce((sum, arr) => sum + arr.length, 0);
                    html += `<div>
                        <div class="flex items-center gap-2 mb-2.5">
                            <h4 class="text-xs font-black text-google-blue uppercase tracking-wider">${escapeHtml(area)}</h4>
                            <span class="text-[10px] font-bold text-slate-400">(${areaCount})</span>
                        </div>`;
                    for (const customer in grouped[branch][area]) {
                        html += `<div class="ml-2 mb-3">
                            <div class="text-[10px] font-bold text-slate-400 mb-2 border-l-2 border-slate-200 pl-2 tracking-widest uppercase">Target: ${escapeHtml(customer)}</div>
                            <div class="grid grid-cols-1 xl:grid-cols-2 gap-2.5">`;
                        grouped[branch][area][customer].forEach(entry => {
                            html += this.renderStoryCard(entry, { multiDay });
                        });
                        html += `</div></div>`;
                    }
                    html += `</div>`;
                }
                html += `</div>`;
            }
            html += `</div>`;
        });
        html += `</div>`;
        return html;
    },
    renderDailyTimelineView(entries, multiDay) {
        const sorted = [...entries].sort((a, b) => (b.latestTs || 0) - (a.latestTs || 0));
        return `
        <div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            <div class="text-xs font-black uppercase tracking-wider text-slate-400 mb-4">Chronological Activity Feed (${sorted.length})</div>
            <div class="relative border-l-2 border-slate-200 ml-3 space-y-4">
                ${sorted.map(entry => {
                    const s = entry.story;
                    const dotColor = entry.isDelayed ? 'bg-red-500' : (entry.movedForward ? 'bg-emerald-500' : 'bg-google-blue');
                    const timeStr = this.formatDailyTimestamp(entry.latestTs, multiDay);
                    const relStr = this.formatDailyRelativeTime(entry.latestTs);
                    return `
                    <div class="relative pl-6">
                        <span class="absolute -left-[7px] top-3 w-3 h-3 rounded-full ${dotColor} ring-4 ring-white"></span>
                        <div class="flex flex-wrap items-center gap-2 mb-1">
                            <span class="text-[11px] font-mono font-bold text-slate-600">${escapeHtml(timeStr || '—')}</span>
                            ${relStr ? `<span class="text-[10px] text-slate-400">(${relStr})</span>` : ''}
                            <span class="text-[10px] font-semibold text-slate-400">• ${escapeHtml(s.branch || 'N/A')} / ${escapeHtml(s.area || 'General')}</span>
                        </div>
                        ${this.renderStoryCard(entry, { multiDay, compactMeta: true })}
                    </div>`;
                }).join('')}
            </div>
        </div>`;
    },
    renderDailyStandupView(entries, multiDay) {
        const personMap = new Map();
        const ensurePerson = (name, role) => {
            const key = name || 'Unassigned';
            if (!personMap.has(key)) {
                personMap.set(key, { name: key, roles: new Set(), entries: [], seenIds: new Set(), actions: [], natureCounts: {}, delayed: 0, moved: 0 });
            }
            const p = personMap.get(key);
            if (role) p.roles.add(role);
            return p;
        };

        entries.forEach(entry => {
            const s = entry.story;
            const entryActions = entry.actions || [];
            const actorsFound = new Set();

            entryActions.forEach(a => {
                if (!a.actor) return;
                actorsFound.add(a.actor);
                const role = a.nature === 'task_test' ? 'QA' : (a.nature === 'pr' || a.nature === 'task_dev' ? 'Dev' : '');
                const p = ensurePerson(a.actor, role);
                p.actions.push(a);
                p.natureCounts[a.nature] = (p.natureCounts[a.nature] || 0) + 1;
                if (!p.seenIds.has(s.id)) {
                    p.seenIds.add(s.id);
                    p.entries.push(entry);
                    if (entry.isDelayed) p.delayed++;
                    if (entry.movedForward) p.moved++;
                }
            });

            // Fallback when no action had an explicit actor
            if (actorsFound.size === 0) {
                const dev = ensurePerson(s.assignedTo || 'Unassigned', 'Dev');
                if (!dev.seenIds.has(s.id)) {
                    dev.seenIds.add(s.id);
                    dev.entries.push(entry);
                    if (entry.isDelayed) dev.delayed++;
                    if (entry.movedForward) dev.moved++;
                }
            }
        });

        const people = [...personMap.values()].sort((a, b) => (b.actions.length - a.actions.length) || (b.entries.length - a.entries.length));
        return `
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            ${people.map(p => {
                const initials = p.name.split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
                const roleLabel = [...p.roles].join(' / ') || 'Team Member';
                const natureTags = Object.entries(p.natureCounts)
                    .sort((a, b) => b[1] - a[1])
                    .map(([nat, cnt]) => {
                        const meta = this.getDailyNatureMeta(nat);
                        return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded-full border ${meta.chipClass}">${meta.icon} ${escapeHtml(meta.label)}: ${cnt}</span>`;
                    }).join('');
                return `
                <div class="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
                    <div class="p-4 bg-slate-50 border-b border-slate-200 space-y-2">
                        <div class="flex items-center justify-between gap-3">
                            <div class="flex items-center gap-3 min-w-0">
                                <div class="w-9 h-9 rounded-full bg-google-blue text-white flex items-center justify-center font-black text-xs shrink-0">${escapeHtml(initials)}</div>
                                <div class="min-w-0">
                                    <div class="font-bold text-slate-800 text-sm truncate">${escapeHtml(p.name)}</div>
                                    <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">${escapeHtml(roleLabel)}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                                <span class="px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 text-[10px] font-bold">${p.actions.length || p.entries.length} Actions</span>
                                ${p.moved > 0 ? `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-bold">✅ ${p.moved}</span>` : ''}
                                ${p.delayed > 0 ? `<span class="px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-bold">⚠️ ${p.delayed}</span>` : ''}
                            </div>
                        </div>
                        ${natureTags ? `<div class="flex flex-wrap gap-1">${natureTags}</div>` : ''}
                    </div>
                    <div class="p-3 space-y-2">
                        ${p.entries.map(entry => this.renderStoryCard(entry, { multiDay, compactMeta: true, focusActor: p.name })).join('')}
                    </div>
                </div>`;
            }).join('')}
        </div>`;
    },
    renderStoryCard(item, options = {}) {
        // Backward compatibility: supports either an activity entry or a raw story
        const isEntry = item && item.story && Array.isArray(item.events);
        const s = isEntry ? item.story : item;
        const allActions = isEntry ? (item.actions || []) : [];
        const focusActions = options.focusActor
            ? allActions.filter(a => a.actor === options.focusActor)
            : allActions;
        const actionsToConsider = focusActions.length > 0 ? focusActions : allActions;
        const activePrCount = isEntry ? item.activePrCount : (Array.isArray(s.pullRequests) ? s.pullRequests.filter(pr => pr && pr.status === 'active').length : 0);
        const isLate = isEntry ? item.isDelayed : (s.calc && s.calc.finalEnd instanceof Date && new Date() > s.calc.finalEnd && !['Tested', 'Closed'].includes(s.state));
        const statusColor = isLate ? 'status-delayed' : 'status-active';
        const timeStr = isEntry ? this.formatDailyTimestamp(item.latestTs, options.multiDay) : '';
        const isExpanded = !!this.getDailyActivityState().expandedStories[String(s.id)];
        const previewLimit = 3;
        const visibleActions = isExpanded ? actionsToConsider : actionsToConsider.slice(0, previewLimit);
        const hiddenCount = Math.max(0, actionsToConsider.length - previewLimit);

        // Unique nature chips for quick scanning of what kind of work happened
        const naturePills = isEntry ? (item.natures || []).map(nat => {
            const meta = this.getDailyNatureMeta(nat);
            return `<span class="text-[9px] font-bold px-1.5 py-0.5 rounded-full border ${meta.chipClass}">${meta.icon} ${escapeHtml(meta.label)}</span>`;
        }).join('') : '';

        return `
        <div class="group bg-white border ${isLate ? 'border-red-200 hover:border-red-400' : 'border-slate-200 hover:border-google-blue'} rounded-xl transition-all overflow-hidden shadow-sm">
            <div onclick="ui.openStoryModal('${s.id}')" class="p-3 cursor-pointer">
                <div class="flex flex-wrap justify-between items-center gap-2 mb-1.5">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="status-badge ${statusColor}">${escapeHtml(s.state)}</span>
                        ${isLate ? `<span class="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 border border-red-200">LATE</span>` : ''}
                        ${naturePills}
                    </div>
                    <div class="flex items-center gap-2">
                        ${!options.compactMeta && timeStr ? `<span class="text-[9px] text-slate-400 font-semibold">${escapeHtml(timeStr)}</span>` : ''}
                        <span class="text-[10px] text-slate-400 font-mono font-bold">#${s.id}</span>
                    </div>
                </div>
                <h5 class="text-xs font-bold text-slate-800 group-hover:text-google-blue transition-colors line-clamp-2">${escapeHtml(s.title)}</h5>

                <!-- Direct Action Log: WHO did WHAT and the NATURE of each action -->
                ${visibleActions.length > 0 ? `
                    <div class="mt-2.5 space-y-1.5">
                        ${visibleActions.map(a => {
                            const aTime = a.ts ? this.formatDailyTimestamp(a.ts, options.multiDay) : '';
                            const summaryHtml = a.url
                                ? `<a href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="hover:text-fuchsia-700 underline">${escapeHtml(a.summary)}</a>`
                                : escapeHtml(a.summary);
                            return `
                            <div class="flex items-start gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-100 text-[11px]">
                                <span class="shrink-0 mt-0.5">${a.icon}</span>
                                <div class="min-w-0 flex-1">
                                    <div class="text-slate-800 font-medium leading-snug break-words">${summaryHtml}</div>
                                    <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9px] text-slate-500 mt-0.5">
                                        ${a.actor ? `<span class="font-bold text-slate-700">👤 ${escapeHtml(a.actor)}</span>` : ''}
                                        <span class="font-mono text-slate-400">${escapeHtml(a.target)}</span>
                                        ${aTime ? `<span class="text-slate-400">• ${escapeHtml(aTime)}</span>` : ''}
                                        ${a.verified === false ? `<span class="italic text-amber-600" title="Inferred from current item state and Changed Date">• inferred</span>` : ''}
                                    </div>
                                </div>
                            </div>`;
                        }).join('')}
                    </div>` : ''}

                <div class="flex flex-wrap items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-100">
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
                        <span class="text-slate-500"><strong class="text-slate-400 uppercase tracking-tight">Dev:</strong> ${escapeHtml(s.assignedTo)}</span>
                        <span class="text-slate-500"><strong class="text-slate-400 uppercase tracking-tight">QA:</strong> ${escapeHtml(s.tester)}</span>
                        ${activePrCount > 0 ? `<span class="text-fuchsia-600 font-bold">🔀 ${activePrCount} open PR</span>` : ''}
                    </div>
                    ${hiddenCount > 0 ? `
                        <button onclick="ui.toggleDailyStoryExpand('${s.id}', event)" class="text-[10px] font-bold text-google-blue hover:underline">
                            ${isExpanded ? 'Show less ▲' : `Show ${hiddenCount} more action${hiddenCount > 1 ? 's' : ''} ▼`}
                        </button>` : ''}
                </div>
            </div>
        </div>`;
    },
    async copyDailyActivitySummary() {
        const range = this._lastDailyRange || this.getDailyActivityRange();
        const entries = this._lastDailyFiltered || this.getDailyActivityEntries(range.fromKey, range.toKey);
        if (entries.length === 0) {
            return ui.showToast('لا توجد أنشطة لنسخها في الفترة المحددة', 'error');
        }
        const moved = entries.filter(e => e.movedForward);
        const delayed = entries.filter(e => e.isDelayed);
        const totalTasks = entries.reduce((sum, e) => sum + e.tasksUpdated.length, 0);
        const totalPRs = entries.reduce((sum, e) => sum + e.prsTouched.length, 0);

        const lines = [];
        lines.push(`📊 Daily Activity Summary — ${range.label}`);
        lines.push(`• Active Stories: ${entries.length} | Moved Forward: ${moved.length} | Delayed Touched: ${delayed.length} | Tasks: ${totalTasks} | PRs: ${totalPRs}`);
        lines.push('');

        if (moved.length > 0) {
            lines.push(`✅ Moved to Resolved / Tested (${moved.length}):`);
            moved.slice(0, 15).forEach(e => lines.push(`  - #${e.story.id} [${e.story.state}] ${e.story.title} (${e.story.assignedTo})`));
            lines.push('');
        }
        if (delayed.length > 0) {
            lines.push(`⚠️ Delayed Stories Touched (${delayed.length}):`);
            delayed.slice(0, 15).forEach(e => lines.push(`  - #${e.story.id} [${e.story.state}] ${e.story.title} (Dev: ${e.story.assignedTo}, QA: ${e.story.tester})`));
            lines.push('');
        }
        const areaMap = {};
        entries.forEach(e => {
            const a = e.story.area || 'General';
            areaMap[a] = (areaMap[a] || 0) + 1;
        });
        lines.push('📂 By Area: ' + Object.entries(areaMap).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`).join(', '));

        const text = lines.join('\n');
        try {
            await navigator.clipboard.writeText(text);
            ui.showToast('تم نسخ ملخص النشاط اليومي بنجاح 📋', 'success');
        } catch (err) {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            ui.showToast('تم نسخ ملخص النشاط اليومي بنجاح 📋', 'success');
        }
    },
    exportDailyActivityToExcel() {
        const range = this.getDailyActivityRange();
        const entries = this.filterDailyActivityEntries(this.getDailyActivityEntries(range.fromKey, range.toKey));
        if (entries.length === 0) return ui.showToast('لا توجد أنشطة مسجلة في الفترة المحددة لتصديرها', 'error');

        const csvEscape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const grouped = entries.reduce((acc, entry) => {
            const s = entry.story;
            const branch = s.branch || 'N/A';
            const area = s.area || 'General';
            const customer = s.customer || 'General';
            if (!acc[branch]) acc[branch] = {};
            if (!acc[branch][area]) acc[branch][area] = {};
            if (!acc[branch][area][customer]) acc[branch][area][customer] = [];
            acc[branch][area][customer].push(entry);
            return acc;
        }, {});

        let csvContent = '\uFEFF';
        csvContent += 'Level,Identifier,Details/Title,Owner (Dev),Tester (QA),Status,Action Natures,Actions Detail (Who & What),Latest Activity,Dev Tasks Updated,Test Tasks Updated,Bugs Touched,PRs Touched,Delayed\n';
        for (const branch in grouped) {
            let branchCount = 0;
            Object.values(grouped[branch]).forEach(area => Object.values(area).forEach(cust => branchCount += cust.length));
            csvContent += `BRANCH,${csvEscape(branch)},Total Items: ${branchCount},,,,,,,,,,,\n`;
            for (const area in grouped[branch]) {
                let areaCount = 0;
                Object.values(grouped[branch][area]).forEach(cust => areaCount += cust.length);
                csvContent += `AREA,${csvEscape(area)},Sub-total: ${areaCount},,,,,,,,,,,\n`;
                for (const customer in grouped[branch][area]) {
                    const list = grouped[branch][area][customer];
                    csvContent += `CUSTOMER,${csvEscape(customer)},Items: ${list.length},,,,,,,,,,,\n`;
                    list.forEach(entry => {
                        const s = entry.story;
                        const natureLabels = (entry.natures || []).map(n => this.getDailyNatureMeta(n).label).join(' | ');
                        const actionsDetail = (entry.actions || []).map(a => `${a.summary}${a.actor ? ` (by ${a.actor})` : ''}`).join(' ; ');
                        const latestTime = entry.latestTs ? new Date(entry.latestTs).toLocaleString('en-GB') : '';
                        csvContent += [
                            'STORY',
                            `#${s.id}`,
                            csvEscape(s.title),
                            csvEscape(s.assignedTo),
                            csvEscape(s.tester),
                            csvEscape(s.state),
                            csvEscape(natureLabels),
                            csvEscape(actionsDetail),
                            csvEscape(latestTime),
                            entry.devTasksCount,
                            entry.testTasksCount,
                            (entry.bugsUpdated || []).length,
                            entry.prsTouched.length,
                            entry.isDelayed ? 'YES' : 'NO'
                        ].join(',') + '\n';
                    });
                }
            }
            csvContent += ',,,,,,,,,,,,,\n';
        }
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        const fileTag = range.fromKey === range.toKey ? range.fromKey : `${range.fromKey}_to_${range.toKey}`;
        link.setAttribute('href', url);
        link.setAttribute('download', `Daily_Report_${fileTag}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    },
    renderInactiveStories() {
        const container = document.getElementById('inactive-stories-container');
        if (!container) return;
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const nonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
        const inactive = nonBacklog.filter(s => {
            const isActive = s.state !== 'Tested' && s.state !== 'Closed';
            const lastChange = s.changedDate ? new Date(s.changedDate) : null;
            return isActive && (!lastChange || lastChange < today);
        });
        if (inactive.length === 0) {
            container.innerHTML = `<div class="col-span-full text-center py-10 text-gray-400">All active stories have been updated today! 🎉</div>`;
            return;
        }
        const groupedByArea = inactive.reduce((groups, story) => {
            const areaName = story.area || "General";
            if (!groups[areaName]) groups[areaName] = [];
            groups[areaName].push(story);
            return groups;
        }, {});
        let html = '';
        const now = new Date();
        for (const area in groupedByArea) {
            html += `
                <div class="col-span-full mt-8 mb-4">
                    <div class="flex items-center gap-3">
                        <h3 class="text-xl font-extrabold text-slate-800">${escapeHtml(area)}</h3>
                        <span class="px-3 py-1 bg-google-blue-light text-google-blue rounded-full text-xs font-bold">${groupedByArea[area].length} Stories</span>
                        <div class="flex-grow h-px bg-slate-200"></div>
                    </div>
                </div>
            `;
            groupedByArea[area].forEach(s => {
                const lastAction = s.changedDate ? new Date(s.changedDate) : now;
                const diffDays = Math.floor(Math.abs(now - lastAction) / (1000 * 60 * 60 * 24));
                let dayColorClass = "text-google-green border-google-green/30 bg-google-green-light";
                if (diffDays > 1 && diffDays <= 3) dayColorClass = "text-amber-500 border-amber-200 bg-google-yellow-light";
                else if (diffDays > 3) dayColorClass = "text-google-red border-google-red/30 bg-google-red-light";
                html += `
                    <div class="col-span-full lg:col-span-1 bg-white p-5 rounded-2xl border border-slate-100 shadow-sm hover:shadow-md transition-all cursor-pointer flex items-center gap-5" onclick="ui.openStoryModal('${s.id}')">
                        <div class="flex flex-col items-center justify-center min-w-[80px] h-[80px] rounded-2xl border-2 ${dayColorClass}">
                            <span class="text-3xl font-black leading-none">${diffDays}</span>
                            <span class="text-[9px] font-bold uppercase mt-1">Days</span>
                        </div>
                        <div class="flex-grow min-w-0">
                            <div class="flex items-center gap-2 mb-1">
                                <span class="text-[10px] font-bold text-slate-400">#${s.id}</span>
                                <span class="px-2 py-0.5 bg-slate-100 text-[9px] font-bold rounded uppercase text-slate-500">${escapeHtml(s.state)}</span>
                                <span class="ml-auto font-bold text-google-blue text-[10px]">P${escapeHtml(s.priority)}</span>
                            </div>
                            <h3 class="font-bold text-slate-800 text-sm mb-1 truncate" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</h3>
                            <div class="flex flex-wrap gap-1 mb-2">${(s.tags || []).map(t => `<span class="px-2 py-0.5 bg-google-red-light text-google-red border border-google-red/30 rounded text-[9px] font-semibold">${escapeHtml(t)}</span>`).join('')}</div>
                            <div class="flex flex-wrap gap-y-1 gap-x-4">
                                <div class="flex items-center gap-1 text-[11px] text-slate-500"><span class="font-semibold text-slate-700">Dev:</span> ${escapeHtml(s.assignedTo || '---')}</div>
                                <div class="flex items-center gap-1 text-[11px] text-slate-500"><span class="font-semibold text-slate-700">QA:</span> ${escapeHtml(s.tester || '---')}</div>
                                <div class="flex items-center gap-1 text-[11px] text-google-red"><span class="font-semibold">Last:</span> ${s.changedDate ? escapeHtml(new Date(s.changedDate).toLocaleDateString('en-GB')) : 'N/A'}</div>
                            </div>
                        </div>
                    </div>
                `;
            });
        }
        container.innerHTML = `<div class="grid grid-cols-1 xl:grid-cols-2 gap-4">${html}</div>`;
    },
    renderSettings() {
        const nonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
        const staff = [...new Set(nonBacklog.map(s => s.assignedTo).concat(nonBacklog.map(s => s.tester)))];
        const staffSelect = document.getElementById('staff-select');
        if (staffSelect) staffSelect.innerHTML = staff.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
        document.getElementById('vacations-list').innerHTML = db.vacations.map((v, i) => `
            <div class="flex justify-between bg-gray-50 p-1 px-2 rounded mb-1"><span>${escapeHtml(v.name)} - ${escapeHtml(v.date)}</span><button onclick="settings.removeVacation(${i})" class="text-google-red">×</button></div>
        `).join('');
        document.getElementById('holidays-list').innerHTML = db.holidays.map((h, i) => `
            <span class="bg-gray-200 px-2 py-1 rounded text-xs inline-flex items-center gap-1 m-1">${escapeHtml(h)} <button onclick="settings.removeHoliday(${i})" class="text-google-red">×</button></span>
        `).join('');
        const usersList = document.getElementById('users-list');
        if (usersList) {
            usersList.innerHTML = db.users.map((u, i) => `
                <div class="flex justify-between items-center bg-gray-50 p-2 rounded border">
                    <div><span class="font-bold text-slate-700">${escapeHtml(u.username)}</span><span class="text-[10px] ml-2 px-2 py-0.5 rounded-full ${u.role === 'admin' ? 'bg-google-red-light text-google-red' : 'bg-google-blue-light text-google-blue'}">${escapeHtml(u.role)}</span></div>
                    <button onclick="settings.removeUser(${i})" class="text-google-red hover:text-red-700 font-bold text-xl">&times;</button>
                </div>
            `).join('');
        }
        tagManager.renderTagsSettings();
    },
    renderAuditorChecklist() {
    const tbody = document.getElementById('auditor-table-body');
    if (!tbody) return;
    const areaFilter = document.getElementById('auditor-area-filter')?.value || 'all';
    const stateFilter = document.getElementById('auditor-state-filter')?.value || 'all';
    const areaSelect = document.getElementById('auditor-area-filter');
    const nonBacklog = currentData.filter(s => !isBacklogStory(s) && isRegularStory(s));
    if (areaSelect && areaSelect.options.length <= 1) {
        const areas = [...new Set(nonBacklog.map(s => s.area || "General"))];
        areaSelect.innerHTML = '<option value="all">All Areas</option>' + areas.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('');
    }
    let filtered = nonBacklog;
    if (areaFilter !== 'all') filtered = filtered.filter(s => (s.area || "General") === areaFilter);
    if (stateFilter !== 'all') filtered = filtered.filter(s => s.state === stateFilter);
    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="10" class="text-center py-8 text-gray-400">No stories match the selected filters.</td></tr>`;
        return;
    }
    const rowsHtml = filtered.map(story => {
        const criteria = this.evaluateStoryCompliance(story);
        const compliancePercent = Math.round((criteria.passedCount / criteria.totalCount) * 100);
        
        // ✅ FIX: استخدام ألوان مضمونة عبر style بدلاً من الكلاسات غير المعرفة
        let barColor = '#ef4444'; // أحمر افتراضي
        if (compliancePercent >= 80) barColor = '#22c55e'; // أخضر
        else if (compliancePercent >= 50) barColor = '#eab308'; // أصفر

        return `
            <tr class="border-b hover:bg-gray-50 transition">
                <td class="px-4 py-3 font-mono text-xs">#${story.id}</td>
                <td class="px-4 py-3 font-medium text-slate-700 max-w-xs truncate" title="${escapeHtml(story.title)}">${escapeHtml(story.title)}</td>
                <td class="px-4 py-3"><span class="status-badge status-active">${escapeHtml(story.state)}</span></td>
                <td class="px-4 py-3 text-center">
                    <div class="flex flex-col items-center gap-1">
                        <span class="text-xs font-bold">${compliancePercent}%</span>
                        <div class="w-full bg-gray-200 rounded-full h-2 max-w-[80px]">
                            <div class="h-2 rounded-full" style="width: ${compliancePercent}%; background-color: ${barColor};"></div>
                        </div>
                    </div>
                </td>
                <td class="px-4 py-3 text-center">${criteria.priority ? '✅' : '❌'}</td>
                <td class="px-4 py-3 text-center">${criteria.iterationPath ? '✅' : '❌'}</td>
                <td class="px-4 py-3 text-center">${criteria.devTasks ? '✅' : '❌'}</td>
                <td class="px-4 py-3 text-center">${criteria.testTasks ? '✅' : '❌'}</td>
                <td class="px-4 py-3 text-center">${criteria.testCasesPass ? '✅' : '❌'}</td>
                <td class="px-4 py-3 text-center">${criteria.bugsClosed ? '✅' : '❌'}</td>
                <td class="px-4 py-3 text-center">${criteria.reviewsClosed ? '✅' : '❌'}</td>
            </tr>
        `;
    }).join('');
    tbody.innerHTML = rowsHtml;
},
    evaluateStoryCompliance(story) {
        let passedCount = 0;
        const totalCount = 7;
        const priorityValid = story.priority && story.priority !== 999 && !isNaN(story.priority);
        if (priorityValid) passedCount++;
        const iterationPathValid = story.iterationPath && /[\d\/]/.test(story.iterationPath);
        if (iterationPathValid) passedCount++;
        const devTasksList = story.tasks.filter(t => ["Development", "DB Modification"].includes(t['Activity']));
        let devTasksValid = devTasksList.length > 0;
        if ((story.state === 'Tested' || story.state === 'Closed') && devTasksValid) {
            const allDevClosed = devTasksList.every(t => ['Closed', 'Resolved'].includes(t['State']));
            devTasksValid = allDevClosed;
        }
        if (devTasksValid) passedCount++;
        const testTasksList = story.tasks.filter(t => t['Activity'] === 'Testing' || (t['Title'] && (t['Title'].toLowerCase().includes('prep') || t['Title'].toLowerCase().includes('preparation'))));
        const testTasksValid = testTasksList.length > 0;
        if (testTasksValid) passedCount++;
        const testCases = story.testCases || [];
        const testCasesValid = testCases.length > 0 && testCases.every(tc => tc.state === 'Pass' || tc.state === 'Not Applicable');
        if (testCasesValid) passedCount++;
        let bugsValid = true;
        if (story.state === 'Tested' || story.state === 'Closed') {
            const bugs = story.bugs || [];
            bugsValid = bugs.length === 0 || bugs.every(b => ['Closed', 'Resolved', 'Cancel'].includes(b['State']));
        }
        if (bugsValid) passedCount++;
        const reviews = story.reviews || [];
        let reviewsValid = true;
        if (reviews.length > 0) reviewsValid = reviews.every(r => ['Closed', 'Resolved'].includes(r.state));
        if (reviewsValid) passedCount++;
        return { passedCount, totalCount, priority: priorityValid, iterationPath: iterationPathValid, devTasks: devTasksValid, testTasks: testTasksValid, testCasesPass: testCasesValid, bugsClosed: bugsValid, reviewsClosed: reviewsValid };
    }
};

// =================================================================
// SETTINGS, TAG MANAGER, COMMENT MANAGER, AZURE DEVOPS
// =================================================================
const settings = {
    addUser() {
        const username = document.getElementById('new-user-name').value;
        const password = document.getElementById('new-user-pass').value;
        const role = document.getElementById('new-user-role').value;
        if (!username || !password) return alert("Please fill all fields");
        if (db.users.some(u => u.username === username)) return alert("User already exists");
        db.users.push({ username, password, role });
        dataProcessor.saveToGitHub().then(() => { ui.showToast("User added successfully", "success"); ui.renderSettings(); });
    },
    removeUser(index) {
        if (db.users[index].username === currentUser.username) return alert("Cannot delete yourself!");
        db.users.splice(index, 1);
        dataProcessor.saveToGitHub();
        ui.renderSettings();
    },
    addVacation() {
        const name = document.getElementById('staff-select').value;
        const date = document.getElementById('vacation-date').value;
        if (!date) return;
        db.vacations.push({ name, date });
        dataProcessor.saveToGitHub();
        ui.renderSettings();
    },
    removeVacation(i) {
        db.vacations.splice(i, 1);
        dataProcessor.saveToGitHub();
        ui.renderSettings();
    },
    addHoliday() {
        const date = document.getElementById('holiday-date').value;
        if (!date) return;
        db.holidays.push(date);
        dataProcessor.saveToGitHub();
        ui.renderSettings();
    }
};

const tagManager = {
    addTag() {
        const input = document.getElementById('new-tag-input');
        const tagName = input.value.trim();
        if (!tagName || db.customTags.includes(tagName)) return;
        db.customTags.push(tagName);
        input.value = '';
        dataProcessor.saveToGitHub();
        this.renderTagsSettings();
        ui.renderAll();
    },
    removeTag(tagName) {
        db.customTags = db.customTags.filter(t => t !== tagName);
        db.currentStories.forEach(s => { if (s.customTag === tagName) delete s.customTag; });
        dataProcessor.saveToGitHub();
        this.renderTagsSettings();
        ui.renderAll();
    },
    assignTagToStory(storyId, tagName) {
        const story = db.currentStories.find(s => s.ID == storyId);
        if (story) { story.customTag = tagName; dataProcessor.saveToGitHub(); }
    },
    renderTagsSettings() {
        const container = document.getElementById('tags-list');
        if (!container) return;
        container.innerHTML = db.customTags.map(tag => `
            <span class="bg-purple-100 text-purple-800 px-3 py-1 rounded-full text-sm font-medium flex items-center gap-2">${escapeHtml(tag)}<button onclick="tagManager.removeTag('${encodeURIComponent(tag)}')" class="text-google-red hover:text-red-700 font-bold">×</button></span>
        `).join('');
    },
    toggleTagInStory(storyId, tagName) {
        tagName = decodeURIComponent(tagName);
        let story = db.currentStories.find(s => (s.id || s.ID) == storyId);
        if (!story) story = db.backlogStories.find(s => (s.id || s.ID) == storyId);
        if (story) {
            if (!story.customTags) story.customTags = [];
            const index = story.customTags.indexOf(tagName);
            if (index > -1) story.customTags.splice(index, 1);
            else story.customTags.push(tagName);
            dataProcessor.saveToGitHub();
            ui.renderKanban();
        } else {
            console.error("Story not found in database for ID:", storyId);
        }
    }
};

const commentManager = {
    updateComment(storyId, text) {
        if (!db.standupCommentsStore) db.standupCommentsStore = {};
        if (!db.standupCommentsStore[storyId]) db.standupCommentsStore[storyId] = [];
        db.standupCommentsStore[storyId].push({
            text: text,
            date: new Date().toLocaleString('en-GB'),
            timestamp: Date.now()
        });
        dataProcessor.saveToGitHub();
        ui.renderAll();
    }
};

async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timeoutMs = AZURE_CONFIG.TIMEOUT;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
            throw new Error(`انتهت مدة الانتظار (${(timeoutMs / 1000 / 60).toFixed(1)} دقيقة). السيرفر لم يستجب.`);
        }
        throw error;
    }
};
const runWithConcurrency = async (items, concurrency, worker) => {
    const results = new Array(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(Math.max(1, concurrency), items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < items.length) {
            const idx = nextIndex++;
            results[idx] = await worker(items[idx], idx);
        }
    }));
    return results;
};

const azureDevOps = {
    async sync() {
        const recordSyncFailure = (errorMessage) => {
            try {
                localStorage.setItem('last_sync_failure', JSON.stringify({
                    failedAt: new Date().toISOString(),
                    error: errorMessage || 'Unknown error'
                }));
            } catch (e) {
                console.warn('Failed to persist sync failure status:', e);
            }
            ui.renderSyncStatus();
        };

        const pat = sessionStorage.getItem('az_pat');
        if (!pat) {
            const msg = "Azure PAT مفقود. الرجاء تسجيل الدخول مجدداً.";
            recordSyncFailure(msg);
            ui.showToast(msg, "error");
            return;
        }

        const syncBtn = document.querySelector("button[onclick='azureDevOps.sync()']");
        const originalText = syncBtn.innerHTML;
        syncBtn.innerHTML = "⏳ جاري المزامنة...";
        syncBtn.disabled = true;
        ui.showLoader();

        // ✅ Snapshot للبيانات الحالية لاسترجاعها لو حصلت مشكلة
        const dbSnapshot = JSON.parse(JSON.stringify(db));

        try {
            const authHeader = 'Basic ' + btoa(':' + pat);

            // ============ Main Query + Backlog Query + PRs List (بالتوازي) ============
            const mainQueryUrl = `https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/wit/wiql/${AZURE_CONFIG.QUERY_ID}?api-version=6.0`;
            const mainQueryPromise = fetchWithTimeout(mainQueryUrl, {
                headers: { 'Authorization': authHeader }
            });

            const backlogQueryPromise = AZURE_CONFIG.BACKLOG_QUERY_ID
                ? fetchWithTimeout(`https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/wit/wiql/${AZURE_CONFIG.BACKLOG_QUERY_ID}?api-version=6.0`, {
                    headers: { 'Authorization': authHeader }
                })
                : Promise.resolve(null);

            // نبدأ جلب الـ PRs بالتوازي لأنه مستقل عن الـ WIQL queries
            const prPromise = this.fetchPullRequests(authHeader).then(
                prs => ({ ok: true, prs }),
                error => ({ ok: false, error })
            );

            const [mainRes, backlogRes] = await Promise.all([mainQueryPromise, backlogQueryPromise]);

            if (!mainRes.ok) {
                throw new Error(`فشل الاتصال بـ Azure Main Query (${mainRes.status} ${mainRes.statusText}). تم إلغاء العملية لحماية البيانات.`);
            }
            const mainData = await mainRes.json();
            if (!mainData || mainData.errorCode) {
                throw new Error(`Azure Main Query رجع خطأ: ${mainData?.message || 'Unknown error'}`);
            }
            const mainRelations = mainData.workItemRelations || [];
            const mainIds = [...new Set(mainRelations.map(r => r.target ? r.target.id : null).filter(id => id))];

            // ============ Backlog Query ============
            let backlogIds = [];
            if (backlogRes) {
                if (!backlogRes.ok) {
                    throw new Error(`فشل الاتصال بـ Azure Backlog Query (${backlogRes.status}). تم إلغاء العملية.`);
                }
                const backlogData = await backlogRes.json();
                if (backlogData.errorCode) {
                    throw new Error(`Azure Backlog رجع خطأ: ${backlogData.message || 'Unknown'}`);
                }
                if (backlogData.workItemRelations && backlogData.workItemRelations.length > 0) {
                    backlogIds = backlogData.workItemRelations.map(r => r.target ? r.target.id : null).filter(id => id);
                } else if (backlogData.workItems && backlogData.workItems.length > 0) {
                    backlogIds = backlogData.workItems.map(wi => wi.id).filter(id => id);
                }
                console.log(`✅ Backlog IDs extracted: ${backlogIds.length}`);
            }

            const allIds = [...new Set([...mainIds, ...backlogIds])];

            if (allIds.length === 0) {
                throw new Error("Azure رجّع 0 عناصر. تم إلغاء المزامنة لحماية البيانات الحالية.");
            }

            // ============ Parallel Batch Fetch ============
            const chunkSize = 200;
            const chunks = [];
            for (let i = 0; i < allIds.length; i += chunkSize) {
                chunks.push(allIds.slice(i, i + chunkSize));
            }
            const batchUrl = `https://dev.azure.com/${AZURE_CONFIG.ORG}/_apis/wit/workitemsbatch?api-version=6.0`;
            const requiredFields = this.getRequiredFields();

            const batchResults = await runWithConcurrency(chunks, 6, async (chunk, idx) => {
                const batchRes = await fetchWithTimeout(batchUrl, {
                    method: 'POST',
                    headers: { 'Authorization': authHeader, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids: chunk, fields: requiredFields })
                });

                if (!batchRes.ok) {
                    throw new Error(`فشل استرجاع تفاصيل الـ Work Items (${batchRes.status}). تم إلغاء العملية.`);
                }
                const batchData = await batchRes.json();
                if (batchData.errorCode || !batchData.value) {
                    throw new Error(`Azure Batch رجع خطأ: ${batchData.message || 'Invalid response'}`);
                }
                console.log(`✅ Batch ${idx + 1}/${chunks.length}: ${batchData.value.length} items loaded`);
                return batchData.value;
            });

            const allDetails = batchResults.flat();

            if (allDetails.length === 0) {
                throw new Error("لم يتم استلام أي تفاصيل من Azure. تم إلغاء المزامنة.");
            }

            // ✅ Build a lightweight map of ALL work items to resolve Areas for PRs
            db.workItemsMap = {};
            allDetails.forEach(d => {
                const fields = d.fields || {};
                db.workItemsMap[d.id] = {
                    id: d.id.toString(),
                    type: fields["System.WorkItemType"] || "",
                    area: fields["MyCompany.MyProcess.BusinessArea"] || "",
                    iterationPath: fields["System.IterationPath"] || "",
                    parentId: fields["System.Parent"] ? fields["System.Parent"].toString() : null,
                    title: fields["System.Title"] || ""
                };
            });

            // ============ بناء الصفوف (بدون حفظ متكرر) ============
            const detailsMap = new Map(allDetails.map(d => [d.id, d.fields]));
            const mainRows = this.buildRowsFromRelations(mainRelations, detailsMap);

            if (mainRows.length === 0) {
                throw new Error("mainRows فاضية. تم إلغاء المزامنة لحماية البيانات.");
            }

            await dataProcessor.processRows(mainRows, { skipSave: true });

            // Backlog (اختياري)
            if (backlogIds.length > 0) {
                const backlogIdSet = new Set(backlogIds);
                const backlogDetails = allDetails.filter(d => backlogIdSet.has(d.id));
                const backlogRows = this.buildBacklogRows(backlogDetails);
                if (backlogRows.length > 0) {
                    await dataProcessor.processBacklogRows(backlogRows, { skipSave: true, skipRender: true });
                } else {
                    console.warn('⚠️ backlogRows فاضية - تم تخطي تحديث الـ backlog.');
                }
            }

            // ============ Pull Requests (اختياري — لا يوقف المزامنة الأساسية) ============
            let prCount = 0;
            const prResult = await prPromise;
            if (prResult.ok) {
                try {
                    const prs = prResult.prs;
                    db.pullRequests = prs;
                    prCount = prs.length;

                    // استكمال تفاصيل الـ Work Items المربوطة بالـ PRs (بما فيها المغلقة أو من Sprints سابقة)
                    await this.enrichWorkItemsMapForPRs(authHeader, prs);

                    // ربط PRs بالقصص عبر الربط الفعلي أولاً ثم الثانوي
                    this.linkPullRequestsToStories();
                    console.log(`✅ تم ربط ${prCount} PR بالقصص.`);
                } catch (prError) {
                    console.warn('⚠️ فشل ربط الـ Pull Requests (المزامنة الأساسية تمت بنجاح):', prError);
                    ui.showToast("⚠️ المزامنة تمت، لكن فشل ربط الـ Pull Requests: " + prError.message, "error");
                }
            } else {
                console.warn('⚠️ فشل تحميل الـ Pull Requests (المزامنة الأساسية تمت بنجاح):', prResult.error);
                ui.showToast("⚠️ المزامنة تمت، لكن فشل جلب الـ Pull Requests: " + prResult.error.message, "error");
            }

            // حفظ مرة واحدة فقط في النهاية بعد اكتمال القصص والـ Backlog والـ PRs
            db.lastSuccessfulSync = new Date().toISOString();
            localStorage.removeItem('last_sync_failure');
            await dataProcessor.saveToGitHub();
            ui.renderAll();

            ui.showToast(`✅ تمت المزامنة بنجاح! (${prCount} PR محدّث)`, "success");

        } catch (error) {
            console.error("Azure Sync Error:", error);

            // ✅ استرجاع البيانات من الـ snapshot لو حصل أي تلف
            db = dbSnapshot;
            recordSyncFailure(error.message);
            ui.showToast("❌ فشل الاتصال بـ Azure: " + error.message, "error");
        } finally {
            ui.hideLoader();
            syncBtn.innerHTML = originalText;
            syncBtn.disabled = false;
        }
    },

    // ============ Pull Requests Fetcher ============
    extractFallbackWorkItemIds(title, sourceRefName) {
        const ids = [];
        const addId = (val) => {
            if (!val) return;
            const s = val.toString();
            const num = parseInt(s, 10);
            // استبعاد أرقام السنوات الشائعة (2020 - 2035)
            if (num >= 2020 && num <= 2035) return;
            if (!ids.includes(s)) ids.push(s);
        };

        const titleStr = String(title || '');
        const branchStr = String(sourceRefName || '').replace(/^refs\/heads\//i, '');

        // 1) أرقام مسبوقة بـ # في العنوان (مثل #12345)
        for (const m of titleStr.matchAll(/#(\d{3,7})\b/g)) {
            addId(m[1]);
        }

        // 2) أرقام في اسم الـ Branch (مثل feature/12345-fix أو US-12345)
        for (const m of branchStr.matchAll(/(?:^|[\/_\-#]|(?:US|WI|BUG|TASK)[-_]?)(\d{4,7})(?=$|[\/_\-\s])/gi)) {
            addId(m[1]);
        }

        // 3) أرقام مستقلة في العنوان كحل أخير
        if (ids.length === 0) {
            for (const m of titleStr.matchAll(/\b(\d{4,7})\b/g)) {
                addId(m[1]);
            }
        }

        return ids;
    },

    async fetchPRWorkItemRefs(authHeader, repoId, prId) {
        if (!repoId || !prId) return [];
        const wiUrl = `https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${prId}/workitems?api-version=7.1`;
        try {
            const res = await fetchWithTimeout(wiUrl, { headers: { 'Authorization': authHeader } });
            if (!res.ok) return [];
            const data = await res.json();
            return Array.isArray(data?.value) ? data.value.map(w => w.id.toString()) : [];
        } catch {
            return [];
        }
    },

    async fetchPullRequests(authHeader) {
        const baseUrl = `https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/git/pullrequests`;
        const [res, activeRes] = await Promise.all([
            fetchWithTimeout(`${baseUrl}?searchCriteria.status=all&$top=500&$expand=WorkItems&api-version=7.1`, {
                headers: { 'Authorization': authHeader }
            }),
            fetchWithTimeout(`${baseUrl}?searchCriteria.status=active&$top=500&$expand=WorkItems&api-version=7.1`, {
                headers: { 'Authorization': authHeader }
            }).catch(e => {
                console.warn('⚠️ تعذر جلب الـ Active PRs الإضافية:', e);
                return null;
            })
        ]);

        if (!res.ok) {
            throw new Error(`فشل جلب الـ Pull Requests (${res.status} ${res.statusText}).`);
        }
        const data = await res.json();
        let rawPRs = Array.isArray(data?.value) ? data.value : [];

        // دمج أي Active PRs غير موجودة في أول 500
        if (activeRes && activeRes.ok) {
            try {
                const activeData = await activeRes.json();
                const activePRs = Array.isArray(activeData?.value) ? activeData.value : [];
                const seen = new Set(rawPRs.map(p => p.pullRequestId));
                activePRs.forEach(p => { if (!seen.has(p.pullRequestId)) rawPRs.push(p); });
            } catch (e) {
                console.warn('⚠️ تعذر تحليل الـ Active PRs الإضافية:', e);
            }
        }

        rawPRs = rawPRs.filter(pr => !isIgnoredPR(pr));

        if (rawPRs.length === 0) {
            console.warn('⚠️ Azure لم يُرجع أي Pull Requests.');
            return [];
        }

        console.log(`✅ تم استلام ${rawPRs.length} Pull Request من Azure.`);

        // الاحتفاظ بالربط السابق إن وُجد للـ PRs المغلقة لتجنب استدعاءات API زائدة
        const prevPRMap = new Map((db.pullRequests || []).map(p => [p.id, p]));
        const fourteenDaysAgo = Date.now() - (14 * 24 * 60 * 60 * 1000);

        // جلب WorkItems الحقيقية من Azure للـ PRs التي لم ترجع workItemRefs من الـ list endpoint
        // (الأولوية للـ Active والحديثة خلال 14 يوماً)
        const prsNeedingWorkItems = rawPRs.filter(pr => {
            const hasRefs = Array.isArray(pr.workItemRefs) && pr.workItemRefs.length > 0;
            if (hasRefs) return false;
            const prev = prevPRMap.get(pr.pullRequestId);
            if (pr.status !== 'active' && prev && Array.isArray(prev.linkedWorkItemIds) && prev.linkedWorkItemIds.length > 0) {
                return false;
            }
            const createdMs = pr.creationDate ? new Date(pr.creationDate).getTime() : 0;
            return pr.status === 'active' || createdMs >= fourteenDaysAgo;
        });

        const fetchedRefsMap = new Map();
        await runWithConcurrency(prsNeedingWorkItems, 12, async (pr) => {
            const ids = await this.fetchPRWorkItemRefs(authHeader, pr.repository?.id, pr.pullRequestId);
            if (ids.length > 0) fetchedRefsMap.set(pr.pullRequestId, ids);
        });

        return rawPRs.map(pr => {
            const creationDate = pr.creationDate ? new Date(pr.creationDate) : null;
            const closedDate = (pr.closedDate && !pr.closedDate.toString().startsWith('9999'))
                ? new Date(pr.closedDate)
                : null;
            let cycleTimeHours = null;
            if (pr.status === 'completed' && creationDate && closedDate) {
                cycleTimeHours = (closedDate.getTime() - creationDate.getTime()) / (1000 * 60 * 60);
            }

            // 1) الأولوية القصوى: الربط الفعلي على Azure
            let linkedWorkItemIds = (pr.workItemRefs || []).map(w => w.id.toString());
            if (linkedWorkItemIds.length === 0 && fetchedRefsMap.has(pr.pullRequestId)) {
                linkedWorkItemIds = fetchedRefsMap.get(pr.pullRequestId);
            }
            if (linkedWorkItemIds.length === 0) {
                const prev = prevPRMap.get(pr.pullRequestId);
                if (prev && Array.isArray(prev.linkedWorkItemIds) && prev.linkedWorkItemIds.length > 0 && prev.linkSource === 'azure') {
                    linkedWorkItemIds = prev.linkedWorkItemIds;
                }
            }

            // 2) حل ثانوي فقط عند عدم وجود ربط فعلي على Azure: العنوان ثم الـ Branch
            const fallbackWorkItemIds = linkedWorkItemIds.length === 0
                ? this.extractFallbackWorkItemIds(pr.title, pr.sourceRefName)
                : [];

            const linkedStoryId = linkedWorkItemIds[0] || fallbackWorkItemIds[0] || null;
            const linkSource = linkedWorkItemIds.length > 0
                ? 'azure'
                : (fallbackWorkItemIds.length > 0 ? 'fallback' : 'none');

            return {
                id: pr.pullRequestId,
                title: pr.title || '',
                status: pr.status || 'unknown',
                createdBy: pr.createdBy?.displayName || 'Unknown',
                repository: pr.repository?.name || 'N/A',
                creationDate: creationDate ? creationDate.toISOString() : null,
                closedDate: closedDate ? closedDate.toISOString() : null,
                cycleTimeHours: cycleTimeHours,
                linkedStoryId: linkedStoryId,
                linkedWorkItemIds: linkedWorkItemIds,
                fallbackWorkItemIds: fallbackWorkItemIds,
                linkSource: linkSource,
                sourceRefName: pr.sourceRefName || '',
                targetRefName: pr.targetRefName || '',
                reviewers: (pr.reviewers || []).map(r => ({
                    name: r.displayName || 'Unknown',
                    vote: r.vote != null ? r.vote : 0
                }))
            };
        });
    },

    async enrichWorkItemsMapForPRs(authHeader, prs) {
        if (!db.workItemsMap) db.workItemsMap = {};
        const fields = "System.Id,System.WorkItemType,System.Title,System.State,System.IterationPath,System.Parent,MyCompany.MyProcess.BusinessArea";

        const fetchMissingIds = async (ids) => {
            const missing = [...new Set(ids.map(id => id.toString()))]
                .filter(id => /^\d+$/.test(id) && !db.workItemsMap[id]);
            if (missing.length === 0) return [];

            const newlyFetchedParents = [];
            const chunkSize = 200;
            const chunks = [];
            for (let i = 0; i < missing.length; i += chunkSize) {
                chunks.push(missing.slice(i, i + chunkSize));
            }
            await runWithConcurrency(chunks, 5, async (chunk) => {
                const url = `https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/wit/workitems?ids=${chunk.join(',')}&fields=${encodeURIComponent(fields)}&errorPolicy=Omit&api-version=7.1`;
                try {
                    const res = await fetchWithTimeout(url, { headers: { 'Authorization': authHeader } });
                    if (!res.ok) return;
                    const data = await res.json();
                    (data?.value || []).forEach(d => {
                        if (!d || !d.id) return;
                        const f = d.fields || {};
                        const parentId = f["System.Parent"] ? f["System.Parent"].toString() : null;
                        db.workItemsMap[d.id] = {
                            id: d.id.toString(),
                            type: f["System.WorkItemType"] || "",
                            area: f["MyCompany.MyProcess.BusinessArea"] || "",
                            iterationPath: f["System.IterationPath"] || "",
                            parentId: parentId,
                            title: f["System.Title"] || ""
                        };
                        if (parentId && !db.workItemsMap[parentId]) {
                            newlyFetchedParents.push(parentId);
                        }
                    });
                } catch (e) {
                    console.warn('⚠️ تعذر جلب تفاصيل بعض Work Items للـ PRs:', e);
                }
            });
            return newlyFetchedParents;
        };

        const allPRWorkItemIds = [];
        (prs || []).forEach(pr => {
            (pr.linkedWorkItemIds || []).forEach(id => allPRWorkItemIds.push(id));
            (pr.fallbackWorkItemIds || []).forEach(id => allPRWorkItemIds.push(id));
            if (pr.linkedStoryId) allPRWorkItemIds.push(pr.linkedStoryId);
        });

        // Hop 1: جلب الـ Work Items المربوطة بالـ PRs
        const parentIds = await fetchMissingIds(allPRWorkItemIds);
        // Hop 2: جلب الـ Parent (مثل User Story / Feature) لو كان ناقصاً أيضاً
        if (parentIds.length > 0) {
            await fetchMissingIds(parentIds);
        }
    },

    linkPullRequestsToStories() {
        const allStories = [...(db.currentStories || []), ...(db.backlogStories || [])];
        const storyIdSet = new Map();
        const childToStory = new Map();

        allStories.forEach(s => {
            if (!s || s.id == null) return;
            storyIdSet.set(s.id.toString(), s);
            s.pullRequests = [];
            const indexChild = (child) => {
                const cid = child?.ID ?? child?.id ?? child?.Id;
                if (cid != null) childToStory.set(cid.toString(), s);
            };
            (s.tasks || []).forEach(indexChild);
            (s.bugs || []).forEach(indexChild);
            (s.testCases || []).forEach(indexChild);
            (s.reviews || []).forEach(indexChild);
        });

        const findStoriesByIds = (ids) => {
            const matched = [];
            const seenStories = new Set();
            const addStory = (story) => {
                if (story && !seenStories.has(story.id.toString())) {
                    seenStories.add(story.id.toString());
                    matched.push(story);
                }
            };

            for (const rawId of ids) {
                if (!rawId) continue;
                const wid = rawId.toString();

                if (storyIdSet.has(wid)) {
                    addStory(storyIdSet.get(wid));
                    continue;
                }
                if (childToStory.has(wid)) {
                    addStory(childToStory.get(wid));
                    continue;
                }

                // تتبع سلسلة الـ Parent عبر workItemsMap
                let current = db.workItemsMap?.[wid];
                const visited = new Set([wid]);
                let depth = 0;
                while (current && depth < 5) {
                    const cid = current.id?.toString();
                    if (cid && storyIdSet.has(cid)) {
                        addStory(storyIdSet.get(cid));
                        break;
                    }
                    if (cid && childToStory.has(cid)) {
                        addStory(childToStory.get(cid));
                        break;
                    }
                    const pid = current.parentId?.toString();
                    if (pid && !visited.has(pid) && db.workItemsMap?.[pid]) {
                        visited.add(pid);
                        current = db.workItemsMap[pid];
                    } else {
                        break;
                    }
                    depth++;
                }
            }
            return matched;
        };

        let linkedPRCount = 0;
        (db.pullRequests || []).forEach(pr => {
            if (isIgnoredPR(pr)) return;
            // الأولوية للربط الفعلي على Azure، ثم الحل الثانوي (العنوان / الـ Branch)
            const azureIds = Array.isArray(pr.linkedWorkItemIds) ? pr.linkedWorkItemIds : [];
            let stories = azureIds.length > 0 ? findStoriesByIds(azureIds) : [];

            if (stories.length === 0) {
                const fallbackIds = [
                    ...(Array.isArray(pr.fallbackWorkItemIds) ? pr.fallbackWorkItemIds : []),
                    ...(pr.linkedStoryId ? [pr.linkedStoryId] : [])
                ];
                stories = findStoriesByIds(fallbackIds);
            }

            if (stories.length > 0) {
                linkedPRCount++;
                stories.forEach(story => {
                    if (!story.pullRequests) story.pullRequests = [];
                    if (!story.pullRequests.some(existing => existing.id === pr.id)) {
                        story.pullRequests.push(pr);
                    }
                });
            }
        });

        console.log(`✅ Linked ${linkedPRCount}/${(db.pullRequests || []).length} PRs to stories.`);
    },
    buildRowsFromRelations(relations, detailsMap) {
        const rows = [];
        relations.forEach(rel => {
            if (!rel.target) return;
            const fields = detailsMap.get(rel.target.id);
            if (!fields) return;
            rows.push({
                'ID': rel.target.id,
                'Work Item Type': fields["System.WorkItemType"],
                'Title': fields["System.Title"],
                'Assigned To': fields["System.AssignedTo"]?.displayName || "Unassigned",
                'Activity': fields["Microsoft.VSTS.Common.Activity"] || "",
                'Original Estimation': fields["NT.OriginalEstimation"] || 0,
                'TimeSheet_DevActualTime': fields["Custom.TimeSheet_DevActualTime"] || 0,
                'TimeSheet_TestingActualTime': fields["Custom.TimeSheet_TestingActualTime"] || 0,
                'Activated Date': fields["Microsoft.VSTS.Common.ActivatedDate"],
                'Business Area': fields["MyCompany.MyProcess.BusinessArea"],
                'Iteration Path': fields["System.IterationPath"],
                'CustomResolvedDate': fields["Custom.CustomResolvedDate"],
                'Tested Date': fields["MyCompany.MyProcess.TestedDate"],
                'Assigned To Tester': fields["MyCompany.MyProcess.Tester"]?.displayName || "Unassigned",
                'Resolved Date': fields["Microsoft.VSTS.Common.ResolvedDate"],
                'State': fields["System.State"],
                'Release Expected Date': fields["MyCompany.MyProcess.Release"],
                'Business Priority': fields["MyCompany.MyProcess.BusinessPriority"],
                'Tags': fields["System.Tags"],
                'Changed Date': fields["System.ChangedDate"],
                'Created Date': fields["System.CreatedDate"],
                'Branch': fields["NT.Branch"],
                'Customer': fields["Nt.Customer"],
                'Backlog Item Type': fields["NT.Backlog.Item.Type"] || ""
            });
        });
        return rows;
    },

    getRequiredFields() {
        return [
            "System.Id", "System.WorkItemType", "System.Title", "System.AssignedTo",
            "Microsoft.VSTS.Common.Activity", "NT.OriginalEstimation",
            "Custom.TimeSheet_DevActualTime", "Custom.TimeSheet_TestingActualTime",
            "Microsoft.VSTS.Common.ActivatedDate", "MyCompany.MyProcess.BusinessArea",
            "System.IterationPath", "Custom.CustomResolvedDate", "MyCompany.MyProcess.TestedDate",
            "MyCompany.MyProcess.Tester", "Microsoft.VSTS.Common.ResolvedDate",
            "System.State", "MyCompany.MyProcess.Release", "MyCompany.MyProcess.BusinessPriority",
            "System.Tags", "System.ChangedDate", "System.CreatedDate", "NT.Branch", "Nt.Customer",
            "NT.Backlog.Item.Type",
            "System.Parent" // ✅ Added to resolve parent of standalone Bugs/Tasks
        ];
    },

    buildBacklogRows(details) {
        const rows = [];
        details.forEach(d => {
            const fields = d.fields || {};
            const state = fields["System.State"] || "";
            if (!["New", "Approved"].includes(state)) return;
            const backlogItemType = fields["NT.Backlog.Item.Type"] || "";
            const area = resolveStoryArea(
                fields["MyCompany.MyProcess.BusinessArea"],
                fields["System.IterationPath"],
                backlogItemType
            );
            rows.push({
                'ID': d.id,
                'Work Item Type': fields["System.WorkItemType"] || "User Story",
                'Title': fields["System.Title"] || "Untitled",
                'Assigned To': fields["System.AssignedTo"]?.displayName || "Unassigned",
                'Business Area': area,
                'Backlog Item Type': backlogItemType,
                'State': state,
                'Business Priority': fields["MyCompany.MyProcess.BusinessPriority"] || 999,
                'Release Expected Date': fields["MyCompany.MyProcess.Release"] ? new Date(fields["MyCompany.MyProcess.Release"]) : null,
                'Tags': fields["System.Tags"] || "",
                'Iteration Path': fields["System.IterationPath"] || "",
                'Changed Date': fields["System.ChangedDate"] ? new Date(fields["System.ChangedDate"]) : null,
                'Created Date': fields["System.CreatedDate"] ? new Date(fields["System.CreatedDate"]) : null
            });
        });
        return rows;
    },

    async addTagToWorkItem(workItemId, tagName = 'PMD') {
        const pat = sessionStorage.getItem('az_pat');
        if (!pat) {
            return { ok: false, error: 'Azure PAT مفقود. الرجاء تسجيل الدخول مجدداً.' };
        }

        const cleanTag = String(tagName || '').trim();
        if (!cleanTag) {
            return { ok: false, error: 'اسم الـ Tag فارغ.' };
        }

        const authHeader = 'Basic ' + btoa(':' + pat);
        const baseUrl = `https://dev.azure.com/${AZURE_CONFIG.ORG}/${AZURE_CONFIG.PROJECT}/_apis/wit/workitems/${encodeURIComponent(workItemId)}`;

        try {
            const getRes = await fetchWithTimeout(`${baseUrl}?fields=System.Tags&api-version=6.0`, {
                headers: { 'Authorization': authHeader }
            });
            if (!getRes.ok) {
                const errText = await getRes.text().catch(() => '');
                return { ok: false, error: `HTTP ${getRes.status} عند قراءة الورك آيتم${errText ? `: ${errText.slice(0, 120)}` : ''}` };
            }

            const itemData = await getRes.json();
            const rawTags = itemData?.fields?.['System.Tags'] || '';
            const existingTags = rawTags
                .split(';')
                .map(t => t.trim())
                .filter(Boolean);

            if (existingTags.some(t => t.toLowerCase() === cleanTag.toLowerCase())) {
                return { ok: true, alreadyExists: true, tags: existingTags };
            }

            const updatedTagsList = [...existingTags, cleanTag];
            const patchRes = await fetchWithTimeout(`${baseUrl}?api-version=6.0`, {
                method: 'PATCH',
                headers: {
                    'Authorization': authHeader,
                    'Content-Type': 'application/json-patch+json'
                },
                body: JSON.stringify([
                    { op: 'add', path: '/fields/System.Tags', value: updatedTagsList.join('; ') }
                ])
            });

            if (!patchRes.ok) {
                const errText = await patchRes.text().catch(() => '');
                const hint = (patchRes.status === 401 || patchRes.status === 403)
                    ? ' (تأكد إن الـ PAT فيه صلاحية Work Items Read & Write)'
                    : '';
                return { ok: false, error: `HTTP ${patchRes.status}${hint}${errText ? `: ${errText.slice(0, 120)}` : ''}` };
            }

            return { ok: true, alreadyExists: false, tags: updatedTagsList };
        } catch (error) {
            return { ok: false, error: error.message || 'خطأ في الاتصال بـ Azure DevOps' };
        }
    },

    saveSettings() {
        const settings = {
            org: document.getElementById('az-org').value,
            project: document.getElementById('az-project').value,
            queryId: document.getElementById('az-query-id').value,
            backlogQueryId: document.getElementById('az-backlog-query-id').value
        };
        localStorage.setItem('az_settings', JSON.stringify(settings));
        ui.showToast("تم حفظ إعدادات Azure بنجاح", "success");
    }
};
function executeWithSave(action, successMsg = 'تم الحفظ بنجاح', errorMsg = 'فشل الحفظ', callback = null) {
    ui.showLoader();
    Promise.resolve(action())
        .then(() => dataProcessor.saveToGitHub())
        .then(() => {
            ui.showToast(successMsg, 'success');
            if (callback) callback();
            else ui.renderAll();
        })
        .catch(err => {
            console.error(err);
            ui.showToast(`${errorMsg}: ${err.message}`, 'error');
        })
        .finally(() => ui.hideLoader());
}

window.onload = () => {
    if (!db.areaComments) db.areaComments = [];
    if (!db.standupCommentsStore) db.standupCommentsStore = {};
    if (!db.pullRequests) db.pullRequests = [];
    if (!db.workItemsMap) db.workItemsMap = {};
    if (!db.workItemHistory) db.workItemHistory = {};
    const saved = localStorage.getItem('saved_creds');
    if (saved) {
        const creds = JSON.parse(saved);
        document.getElementById('username').value = creds.u;
        document.getElementById('password').value = creds.p;
        document.getElementById('gh-token').value = creds.t;
        document.getElementById('az-pat').value = creds.azPat;
        auth.handleLogin();
        
    }
};
