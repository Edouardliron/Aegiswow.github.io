-- AegisRoster : export de la guilde / du raid vers le Google Sheet "Roster Forever - Aegis".
-- Les addons ne peuvent pas envoyer de données sur Internet : on génère un texte à copier-coller.
-- Fiche perso (/aegis fiche) : code « AEGIS1:… » pour le site, onglet Roster.
-- Format roster : AEGIS1|<R|P|S|GA|GO>|<date-guilde>|Nom:CLASSE:ROLE:GROUPE:NIVEAU[:RANG:JOURS_HORS_LIGNE:NOTE];...

local GOLD = "|cffd9b45a"
local function say(msg) print(GOLD .. "Aegis|r : " .. msg) end

local function isSecret(v) return issecretvalue and issecretvalue(v) end

local function shortName(name)
  if not name or isSecret(name) then return nil end
  name = tostring(name)
  if name == "" then return nil end
  if Ambiguate then return Ambiguate(name, "short") end
  return (name:match("^[^-]+")) or name
end

local function clean(s)
  if s == nil or isSecret(s) then return "" end
  return (tostring(s):gsub("[|:;\r\n]", " "))
end

local function line(name, classFile, role, group, level)
  return table.concat({ clean(name), classFile or "", role or "NONE", group or 0, level or 0 }, ":")
end

-- ───────── Groupe / raid ─────────
local function exportGroup()
  local out, n = {}, GetNumGroupMembers()
  if n == 0 then
    local _, classFile = UnitClass("player")
    out[1] = line(shortName(UnitName("player")), classFile, UnitGroupRolesAssigned("player"), 1, UnitLevel("player"))
    return "S", out
  end
  if IsInRaid() then
    for i = 1, n do
      local name, _, subgroup, level, _, classFile, _, _, _, _, _, combatRole = GetRaidRosterInfo(i)
      name = shortName(name)
      if name then out[#out + 1] = line(name, classFile, combatRole, subgroup, level) end
    end
    return "R", out
  end
  local units = { "player" }
  for i = 1, n - 1 do units[#units + 1] = "party" .. i end
  for _, u in ipairs(units) do
    local name = shortName((UnitName(u)))
    if name then
      local _, classFile = UnitClass(u)
      out[#out + 1] = line(name, classFile, UnitGroupRolesAssigned(u), 1, UnitLevel(u))
    end
  end
  return "P", out
end

-- ───────── Guilde ─────────
local function classFileOf(classID)
  if not classID then return "" end
  if C_CreatureInfo and C_CreatureInfo.GetClassInfo then
    local ci = C_CreatureInfo.GetClassInfo(classID)
    if ci and ci.classFile then return ci.classFile end
  end
  if GetClassInfo then
    local _, f = GetClassInfo(classID)
    return f or ""
  end
  return ""
end

local function guildLine(name, classFile, level, rank, seen, note)
  return table.concat({ clean(name), classFile or "", "NONE", 0, level or 0, clean(rank), seen or "", clean(note):sub(1, 40) }, ":")
end

local GUILD_CLUB = (Enum and Enum.ClubType and Enum.ClubType.Guild) or 2
local OFFLINE = (Enum and Enum.ClubMemberPresence and Enum.ClubMemberPresence.Offline) or 3
local UNKNOWN = (Enum and Enum.ClubMemberPresence and Enum.ClubMemberPresence.Unknown) or 0

-- Méthode 1 : API Communautés (C_Club), qui liste aussi les membres hors ligne
local function guildFromClub(onlineOnly)
  if not (C_Club and C_Club.GetGuildClubId and C_Club.GetClubMembers and C_Club.GetMemberInfo) then return nil end
  local okId, clubId = pcall(C_Club.GetGuildClubId)
  if not okId or not clubId or isSecret(clubId) then return nil end
  -- Sécurité : la communauté lue doit être une guilde (jamais le groupe du BG)
  if C_Club.GetClubInfo then
    local okI, ci = pcall(C_Club.GetClubInfo, clubId)
    if okI and ci and ci.clubType ~= nil and not isSecret(ci.clubType) and ci.clubType ~= GUILD_CLUB then return nil end
  end
  local okM, ids = pcall(C_Club.GetClubMembers, clubId)
  if not okM or type(ids) ~= "table" or #ids == 0 then return nil end
  local out, offline, missing = {}, 0, 0
  for _, id in ipairs(ids) do
    local ok, info = pcall(C_Club.GetMemberInfo, clubId, id)
    local name = ok and info and shortName(info.name)
    -- Un membre de guilde a toujours un rang de guilde ; sinon on l'ignore
    local rank = name and info.guildRank
    if rank and (isSecret(rank) or rank == "") then rank = nil end
    if name and info.clubType ~= nil and not isSecret(info.clubType) and info.clubType ~= GUILD_CLUB then rank = nil end
    if not name or not rank then
      missing = missing + 1
    else
      local online = info.presence ~= OFFLINE and info.presence ~= UNKNOWN
      if online or not onlineOnly then
        local seen = "on"
        if not online then
          offline = offline + 1
          seen = info.lastOnlineYear and tostring((info.lastOnlineYear or 0) * 365 + (info.lastOnlineMonth or 0) * 30 + (info.lastOnlineDay or 0)) or ""
        end
        out[#out + 1] = guildLine(name, classFileOf(info.classID), info.level, rank, seen, info.memberNote)
      end
    end
  end
  return out, offline, missing
end

-- Méthode 2 : ancienne API (repli)
local function guildFromRoster(onlineOnly)
  local out, offline = {}, 0
  for i = 1, (GetNumGuildMembers()) do
    local name, rankName, _, level, _, _, note, _, online, _, classFile = GetGuildRosterInfo(i)
    name = shortName(name)
    if rankName and (isSecret(rankName) or rankName == "") then rankName = nil end
    if name and rankName and (online or not onlineOnly) then
      local seen = "on"
      if not online then
        offline = offline + 1
        seen = ""
        if GetGuildRosterLastOnline then
          local y, m, d = GetGuildRosterLastOnline(i)
          if y then seen = tostring((y or 0) * 365 + (m or 0) * 30 + (d or 0)) end
        end
      end
      out[#out + 1] = guildLine(name, classFile, level, rankName, seen, note)
    end
  end
  return out, offline, 0
end

local function exportGuild(onlineOnly)
  local total = GetNumGuildMembers() or 0
  local a, aOff, aMiss = guildFromClub(onlineOnly)
  local b, bOff = guildFromRoster(onlineOnly)
  local list, off, miss = b, bOff, 0
  if a and #a >= #b then list, off, miss = a, aOff, aMiss end
  return onlineOnly and "GO" or "GA", list, off, miss, total
end

-- ───────── Fenêtre de copie ─────────
local frame
local function showExport(text, info, hint)
  if not frame then
    frame = CreateFrame("Frame", "AegisRosterFrame", UIParent, "BasicFrameTemplateWithInset")
    frame:SetSize(560, 300)
    frame:SetPoint("CENTER")
    frame:SetFrameStrata("DIALOG")
    frame:SetMovable(true)
    frame:EnableMouse(true)
    frame:RegisterForDrag("LeftButton")
    frame:SetScript("OnDragStart", frame.StartMoving)
    frame:SetScript("OnDragStop", frame.StopMovingOrSizing)

    frame.title = frame:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
    frame.title:SetPoint("TOP", 0, -5)
    frame.title:SetText(GOLD .. "Aegis|r - Export roster")

    frame.info = frame:CreateFontString(nil, "OVERLAY", "GameFontNormalSmall")
    frame.info:SetPoint("TOPLEFT", 14, -32)
    frame.info:SetPoint("TOPRIGHT", -14, -32)
    frame.info:SetJustifyH("LEFT")

    local scroll = CreateFrame("ScrollFrame", nil, frame, "UIPanelScrollFrameTemplate")
    scroll:SetPoint("TOPLEFT", 14, -60)
    scroll:SetPoint("BOTTOMRIGHT", -34, 42)

    local eb = CreateFrame("EditBox", nil, scroll)
    eb:SetMultiLine(true)
    eb:SetFontObject(ChatFontNormal)
    eb:SetWidth(500)
    eb:SetAutoFocus(false)
    eb:SetScript("OnEscapePressed", function() frame:Hide() end)
    eb:SetScript("OnTextChanged", function(self, userInput)
      if userInput then self:SetText(frame.text or ""); self:HighlightText() end
    end)
    scroll:SetScrollChild(eb)
    frame.eb = eb

    local btn = CreateFrame("Button", nil, frame, "UIPanelButtonTemplate")
    btn:SetSize(170, 22)
    btn:SetPoint("BOTTOM", 0, 12)
    btn:SetText("Tout sélectionner")
    btn:SetScript("OnClick", function() eb:SetFocus(); eb:HighlightText() end)

    tinsert(UISpecialFrames, "AegisRosterFrame")
  end
  frame.text = text
  frame.info:SetText(info .. "\n" .. (hint or "Ctrl+C, puis colle dans l'onglet Import du sheet (case B6)."))
  frame.eb:SetText(text)
  frame:Show()
  frame.eb:SetFocus()
  frame.eb:HighlightText()
end

local function makeText(kind, list, when)
  local meta = date("%Y%m%d-%H%M", when)
  local guild = IsInGuild() and GetGuildInfo("player")
  if guild then meta = meta .. "-" .. clean(guild) end
  return "AEGIS1|" .. kind .. "|" .. meta .. "|" .. table.concat(list, ";")
end

local function requestRoster()
  if C_GuildInfo and C_GuildInfo.GuildRoster then C_GuildInfo.GuildRoster() elseif GuildRoster then GuildRoster() end
end

-- BG / arène : le jeu masque une partie des infos de joueurs aux addons pendant la partie
local function inPvP()
  local _, t = IsInInstance()
  return t == "pvp" or t == "arena"
end

-- ───────── Copie de la guilde (sauvegardée entre les sessions) ─────────
-- Prise automatiquement hors BG, pour pouvoir exporter la guilde même en BG.
AegisRosterDB = AegisRosterDB or {}

local function snapshotGuild()
  if not IsInGuild() or inPvP() then return false end
  local kind, list, off, miss, total = exportGuild(false)
  if #list == 0 or miss > 0 or (total > 0 and #list < total * 0.9) then return false end
  AegisRosterDB.guild = { at = time(), list = list, off = off, total = total, name = GetGuildInfo("player") }
  return true
end

local function showSnapshot(reason)
  local g = AegisRosterDB.guild
  if not g or not g.list or #g.list == 0 or (g.name and IsInGuild() and g.name ~= GetGuildInfo("player")) then
    say(reason .. " Aucune copie de la guilde n'est encore sauvegardée : fais /aegis guilde une fois hors BG.")
    return
  end
  showExport(makeText("GA", g.list, g.at), string.format(
    "Guilde (copie du %s) : %d personnages (%d hors ligne). %s",
    date("%d/%m à %Hh%M", g.at), #g.list, g.off or 0, reason))
end

local function runGuild(onlineOnly)
  if not IsInGuild() then say("tu n'es pas en guilde."); return end
  if not onlineOnly and SetGuildRosterShowOffline then SetGuildRosterShowOffline(true) end
  requestRoster()
  say("chargement de la liste de guilde...")
  C_Timer.After(2, function()
    local kind, list, off, miss, total = exportGuild(onlineOnly)
    local incomplete = #list == 0 or (not onlineOnly and total > 0 and #list < total * 0.9)
    if incomplete and not onlineOnly and AegisRosterDB.guild then
      showSnapshot(string.format("Liste de guilde illisible pour l'instant (%d sur %d%s) : voici la dernière copie complète.",
        #list, total, inPvP() and ", tu es en BG" or ""))
      return
    end
    if #list == 0 then say("liste vide, réessaie dans quelques secondes."); return end
    if not onlineOnly then snapshotGuild() end
    local info = string.format("%s : %d personnages exportés (%d hors ligne) sur %d membres.",
      onlineOnly and "Guilde (connectés)" or "Guilde (tous)", #list, off, total)
    if miss > 0 then info = info .. string.format(" %d pas encore chargés : refais /aegis guilde.", miss) end
    showExport(makeText(kind, list), info)
  end)
end


-- ───────── Fiche perso pour le site (/aegis fiche) ─────────
-- Code « AEGIS1:… » (JSON en base64) à coller sur le site, onglet Roster → Envoyer ma fiche.
-- Les recettes sont lues quand tu ouvres la fenêtre d'un métier : ouvre-les une fois avant /aegis fiche.

local SLOTS = { 1, 2, 3, 15, 5, 9, 10, 6, 7, 8, 11, 12, 13, 14, 16, 17, 18 }

local function try(fn, ...)
  if type(fn) ~= "function" then return nil end
  local ok, a, b, c, d, e, f, g = pcall(fn, ...)
  if ok then return a, b, c, d, e, f, g end
  return nil
end

local function charKey()
  local name = UnitName("player") or "?"
  local realm = (GetRealmName and GetRealmName()) or ""
  return name .. "-" .. realm
end

local function store()
  AegisRosterDB = AegisRosterDB or {}
  AegisRosterDB.fiches = AegisRosterDB.fiches or {}
  local k = charKey()
  AegisRosterDB.fiches[k] = AegisRosterDB.fiches[k] or { recipes = {} }
  AegisRosterDB.fiches[k].recipes = AegisRosterDB.fiches[k].recipes or {}
  return AegisRosterDB.fiches[k]
end

---------------------------------------------------------------------------
-- JSON et base64 minimalistes
---------------------------------------------------------------------------
local function jsonStr(s)
  s = tostring(s)
  s = s:gsub('[%c"\\]', function(c)
    if c == '"' then return '\\"' elseif c == "\\" then return "\\\\"
    elseif c == "\n" then return "\\n" elseif c == "\t" then return "\\t" end
    return string.format("\\u%04x", c:byte())
  end)
  return '"' .. s .. '"'
end

local function isArray(t)
  local n = 0
  for _ in pairs(t) do n = n + 1 end
  return n == #t
end

local function toJSON(v)
  local tv = type(v)
  if tv == "nil" then return "null"
  elseif tv == "boolean" then return v and "true" or "false"
  elseif tv == "number" then return (v ~= v or v == math.huge or v == -math.huge) and "0" or tostring(v)
  elseif tv == "string" then return jsonStr(v)
  elseif tv == "table" then
    local out = {}
    if isArray(v) then
      for i = 1, #v do out[#out + 1] = toJSON(v[i]) end
      return "[" .. table.concat(out, ",") .. "]"
    end
    for k, val in pairs(v) do out[#out + 1] = jsonStr(k) .. ":" .. toJSON(val) end
    return "{" .. table.concat(out, ",") .. "}"
  end
  return "null"
end

local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local function base64(data)
  local out = {}
  for i = 1, #data, 3 do
    local a, b, c = data:byte(i, i + 2)
    local n = a * 65536 + (b or 0) * 256 + (c or 0)
    local c1 = math.floor(n / 262144) % 64
    local c2 = math.floor(n / 4096) % 64
    local c3 = math.floor(n / 64) % 64
    local c4 = n % 64
    out[#out + 1] = B64:sub(c1 + 1, c1 + 1) .. B64:sub(c2 + 1, c2 + 1)
      .. (b and B64:sub(c3 + 1, c3 + 1) or "=") .. (c and B64:sub(c4 + 1, c4 + 1) or "=")
  end
  return table.concat(out)
end

---------------------------------------------------------------------------
-- Lecture du personnage
---------------------------------------------------------------------------
local function readGear()
  local gear = {}
  for _, slot in ipairs(SLOTS) do
    local link = try(GetInventoryItemLink, "player", slot)
    if link then
      local itemString = link:match("item:([%-%d:]+)")
      local id, ench, suffix
      if itemString then
        local parts = { strsplit(":", itemString) }
        id = tonumber(parts[1]); ench = tonumber(parts[2]); suffix = tonumber(parts[7])
      end
      local name = link:match("%[(.-)%]")
      local q = try(GetInventoryItemQuality, "player", slot)
      local ilvl
      if C_Item and C_Item.GetDetailedItemLevelInfo then ilvl = try(C_Item.GetDetailedItemLevelInfo, link)
      elseif GetDetailedItemLevelInfo then ilvl = try(GetDetailedItemLevelInfo, link) end
      gear[#gear + 1] = { s = slot, id = id, n = name, q = q, e = (ench and ench > 0) and ench or nil, rs = (suffix and suffix ~= 0) and suffix or nil, l = ilvl }
    end
  end
  return gear
end

-- Talents de WoW Forever (C_Traits) rangés comme les arbres de WowSims : le chiffre i de l'arbre t est
-- le rang du i-ème talent de l'arbre t. Table reprise de WowSimsExporter (licence MIT), source wowsims/forever.
local talentDefinitionIds = {
    DRUID = {
        { 134384, 134385, 134386, 134392, 134388, 134390, 134387, 134389, 134391, 134393, 134394, 142590, 134395, 134396, 134397, 134398 }, -- Balance
        { 134399, 134400, 134404, 134401, 134402, 134403, 134406, 134409, 134405, 134407, 134413, 134410, 134412, 134408, 134416, 134411, 134414, 134415, 134417, 145859 }, -- Feral Combat
        { 134418, 134419, 134383, 134381, 134380, 134378, 134377, 134379, 134376, 134375, 134373, 134382, 134372, 134370, 134374, 134371 }, -- Restoration
    },
    HUNTER = {
        { 134422, 134438, 134437, 134436, 134434, 134435, 134432, 134431, 134430, 134429, 134428, 134427, 134426, 134425, 134424, 134423 }, -- Beast Mastery
        { 134478, 134477, 134476, 142622, 134474, 134473, 134470, 134471, 134472, 134469, 134467, 134464, 134466, 134465, 134463, 134462 }, -- Marksmanship
        { 134461, 134460, 134459, 134458, 134457, 134455, 134456, 134452, 134451, 134453, 142607, 134454, 134448, 134450, 142606, 134446, 142605, 134449 }, -- Survival
    },
    MAGE = {
        { 135345, 135343, 135332, 135342, 135341, 135340, 135339, 135338, 135337, 135336, 135335, 135334, 135333, 145958, 135331, 135330, 135329, 135328 }, -- Arcane
        { 135326, 135325, 135324, 135323, 135322, 135319, 135321, 135320, 135327, 135318, 135317, 135316, 135315, 135314, 135313, 135312, 135311 }, -- Fire
        { 135310, 135309, 135308, 135307, 135304, 135305, 135306, 135302, 135301, 135297, 135300, 135299, 135298, 135295, 135296, 135294, 135293, 135292 }, -- Frost
    },
    PALADIN = {
        { 134830, 145961, 134828, 142623, 134829, 134822, 134820, 134824, 135234, 134819, 142625, 134825, 142624, 134818, 145962, 134816, 134815 }, -- Holy
        { 134827, 135151, 135163, 135162, 135157, 135150, 135158, 142626, 135155, 142630, 135159, 135161, 135164, 135153, 135152, 142631, 142627 }, -- Protection
        { 135237, 135236, 135235, 135233, 135231, 135232, 134826, 135226, 135229, 135228, 135230, 135227, 145960, 135224, 135223, 142634, 135222 }, -- Retribution
    },
    PRIEST = {
        { 142599, 135380, 135379, 135378, 142598, 135367, 135375, 135372, 135374, 135376, 135373, 135371, 135368, 135369, 135364, 135365, 135370, 135366 }, -- Discipline
        { 135397, 135396, 142601, 135394, 135393, 135392, 135391, 135390, 135389, 135388, 135387, 135386, 135385, 135384, 135383, 135382, 135381 }, -- Holy
        { 142597, 135362, 135363, 135361, 135360, 135359, 135358, 135356, 135355, 135353, 135350, 135351, 135354, 135349, 142600, 135348, 135347 }, -- Shadow
    },
    ROGUE = {
        { 135272, 135253, 135252, 135251, 135247, 135269, 135250, 135248, 135246, 135244, 135245, 135243, 145964, 135242, 135241, 135240, 135239 }, -- Assassination
        { 135238, 135271, 145370, 135249, 135268, 135267, 135262, 135266, 135265, 135289, 135263, 138268, 135256, 135260, 145965, 135258, 135257, 135270, 135254 }, -- Combat
        { 135281, 135291, 135290, 135275, 135286, 135279, 135287, 135285, 135273, 135282, 135283, 135284, 142619, 135277, 135276, 135278, 135280, 142618 }, -- Subtlety
    },
    SHAMAN = {
        { 134234, 134233, 134230, 134228, 134232, 134231, 134229, 134226, 134225, 134224, 134223, 134222, 134221, 134220, 134227, 134219 }, -- Elemental
        { 134218, 134214, 134217, 134215, 134216, 134212, 134211, 134210, 134209, 134207, 134208, 134204, 134213, 134206, 134205, 134203, 134202, 134201 }, -- Enhancement
        { 134200, 134190, 134195, 134197, 134196, 134198, 134192, 134194, 134193, 134199, 134191, 134189, 134188, 134187, 134186, 134185 }, -- Restoration
    },
    WARLOCK = {
        { 135452, 135456, 135455, 135454, 135453, 135451, 135450, 135449, 135447, 135448, 142628, 135445, 135444, 135443, 135442, 135441, 135440 }, -- Affliction
        { 135436, 135439, 135438, 135437, 135433, 135435, 135434, 135430, 135432, 135431, 135429, 135428, 135426, 135427, 135425, 135423, 135424, 135422, 135421 }, -- Demonology
        { 135412, 135420, 135419, 135416, 135418, 135417, 135414, 135415, 135413, 135410, 135411, 135409, 135407, 135408, 135406, 135405 }, -- Destruction
    },
    WARRIOR = {
        { 135489, 135488, 135487, 135486, 135485, 135483, 135482, 135481, 135480, 135479, 135478, 141974, 135476, 135475, 142604, 135473, 135472 }, -- Arms
        { 135469, 135470, 142603, 135468, 135484, 135466, 135465, 135462, 135464, 145966, 135463, 135509, 135458, 145863, 135457, 135508, 135459, 135461 }, -- Fury
        { 135505, 135507, 145864, 135506, 135500, 135503, 135501, 135502, 135498, 142602, 135499, 135497, 135494, 135495, 135496, 135492, 135493, 135490 }, -- Protection
    },
}

local function foreverRanks()
  if not C_Traits then return nil end
  local cfg = (C_ClassTalents and C_ClassTalents.GetActiveConfigID and try(C_ClassTalents.GetActiveConfigID))
  if not cfg and C_SpecializationInfo and C_SpecializationInfo.GetCombatConfigIDForSpecGroup then
    local group = (C_SpecializationInfo.GetActiveSpecGroup and try(C_SpecializationInfo.GetActiveSpecGroup)) or 1
    cfg = try(C_SpecializationInfo.GetCombatConfigIDForSpecGroup, group)
  end
  if not cfg then return nil end
  local info = try(C_Traits.GetConfigInfo, cfg)
  if not info or not info.treeIDs then return nil end
  local ranks = {}
  for _, treeID in ipairs(info.treeIDs) do
    for _, nodeID in ipairs(try(C_Traits.GetTreeNodes, treeID) or {}) do
      local node = try(C_Traits.GetNodeInfo, cfg, nodeID)
      local rank = node and (node.currentRank or node.ranksPurchased) or 0
      if rank > 0 and node.activeEntry then
        local entry = try(C_Traits.GetEntryInfo, cfg, node.activeEntry.entryID)
        if entry and entry.definitionID then ranks[entry.definitionID] = rank end
      end
    end
  end
  return ranks
end

local function readTalents()
  local t = { trees = {} }
  -- WoW Forever : chaîne de talents au format WowSims (« 0500032-05-3 ») et points par arbre
  local _, classFile = UnitClass("player")
  local defs = talentDefinitionIds[classFile]
  local ranks = defs and foreverRanks()
  if ranks then
    local parts, pts = {}, {}
    for i, ids in ipairs(defs) do
      local digits, sum = {}, 0
      for j, id in ipairs(ids) do
        local r = ranks[id] or 0
        digits[j] = tostring(r); sum = sum + r
      end
      parts[i] = (table.concat(digits):gsub("0+$", ""))
      pts[i] = sum
    end
    t.s = (table.concat(parts, "-"):gsub("%-+$", ""))
    t.p = pts
  end
  -- Arbres façon Classic (3 arbres et des points)
  local tabs = try(GetNumTalentTabs)
  if tabs and tabs > 0 then
    for i = 1, tabs do
      local a, b, c, d, e = try(GetTalentTabInfo, i)
      -- Selon les versions : (name, icon, points, bg) ou (id, name, desc, icon, points)
      local name, points = a, c
      if type(a) == "number" then name, points = b, e end
      t.trees[#t.trees + 1] = { n = name, p = tonumber(points) or 0 }
    end
  end
  -- Spécialisation façon Retail
  local specIndex = try(GetSpecialization)
  if specIndex then
    local _, specName = try(GetSpecializationInfo, specIndex)
    t.spec = specName
  end
  -- Code d'import des talents (si l'API moderne existe)
  if C_ClassTalents and C_ClassTalents.GetActiveConfigID and C_Traits and C_Traits.GenerateImportString then
    local cfg = try(C_ClassTalents.GetActiveConfigID)
    if cfg then t.code = try(C_Traits.GenerateImportString, cfg) end
  end
  return t
end

local function readProfessions()
  local list = {}
  if GetProfessions and GetProfessionInfo then
    local p1, p2, arch, fish, cook = GetProfessions()
    for _, idx in ipairs({ p1, p2, cook, fish, arch }) do
      if idx then
        local name, _, rank, max = try(GetProfessionInfo, idx)
        if name then list[#list + 1] = { n = name, r = rank, m = max } end
      end
    end
  end
  if #list == 0 and GetNumSkillLines then
    local section = ""
    for i = 1, (try(GetNumSkillLines) or 0) do
      local name, header, _, rank, _, _, max = try(GetSkillLineInfo, i)
      if header then
        section = (name or ""):lower()
      elseif name and (section:find("tier") or section:find("profession") or section:find("secondary") or section:find("secondaire")) then
        list[#list + 1] = { n = name, r = rank, m = max }
      end
    end
  end
  return list
end

-- Recettes : lues quand la fenêtre d'un métier est ouverte
local function scanRecipes()
  local db = store()
  local profName, recipes, api, total = nil, {}, "aucune", 0

  -- API moderne (client actuel)
  if C_TradeSkillUI and C_TradeSkillUI.GetAllRecipeIDs then
    if try(C_TradeSkillUI.IsTradeSkillLinked) or try(C_TradeSkillUI.IsTradeSkillGuild) then return end
    api = "C_TradeSkillUI"
    local info = try(C_TradeSkillUI.GetBaseProfessionInfo)
    local child = try(C_TradeSkillUI.GetChildProfessionInfo)
    profName = (info and (info.professionName or info.parentProfessionName)) or (child and (child.parentProfessionName or child.professionName))
    if (not profName or profName == "") and GetTradeSkillLine then profName = try(GetTradeSkillLine) end
    local ids = try(C_TradeSkillUI.GetAllRecipeIDs) or {}
    total = #ids
    for _, id in ipairs(ids) do
      local r = try(C_TradeSkillUI.GetRecipeInfo, id)
      if r and r.learned and r.name then recipes[#recipes + 1] = { id, r.name } end
    end
  end

  -- API Classic (repli si la moderne n'a rien donné)
  if #recipes == 0 and GetNumTradeSkills then
    local n = try(GetNumTradeSkills) or 0
    if n > 0 then
      api = "GetTradeSkillInfo"; total = n
      profName = profName or try(GetTradeSkillLine)
      for i = 1, n do
        local name, kind = try(GetTradeSkillInfo, i)
        if name and kind ~= "header" and kind ~= "subheader" then
          local link = try(GetTradeSkillItemLink, i) or try(GetTradeSkillRecipeLink, i)
          local id = link and tonumber(link:match("item:(%d+)") or link:match("enchant:(%d+)"))
          recipes[#recipes + 1] = { id or 0, name }
        end
      end
      if #recipes > 0 then db.recipeIdType = "item" end
    end
  end

  db.lastScan = { at = time(), api = api, prof = profName or "?", total = total, learned = #recipes }
  if profName and profName ~= "" and #recipes > 0 then
    db.recipes[profName] = recipes
    db.recipesAt = time()
    say(string.format("%d recettes de %s enregistrées pour ta fiche.", #recipes, profName))
  end
end

-- Enchantement sur les anciens clients (fenêtre « Craft »)
local function scanCrafts()
  if not GetNumCrafts then return end
  local db = store()
  local profName = try(GetCraftDisplaySkillLine) or try(GetCraftName)
  local recipes = {}
  for i = 1, (try(GetNumCrafts) or 0) do
    local name, _, kind = try(GetCraftInfo, i)
    if name and kind ~= "header" then
      local link = try(GetCraftItemLink, i)
      local id = link and tonumber(link:match("enchant:(%d+)") or link:match("item:(%d+)"))
      recipes[#recipes + 1] = { id or 0, name }
    end
  end
  if profName and #recipes > 0 then db.recipes[profName] = recipes end
end

local function buildPayload()
  local db = store()
  local _, classFile = UnitClass("player")
  local _, raceFile = UnitRace("player")
  local guild = try(GetGuildInfo, "player")
  local avg, equipped = try(GetAverageItemLevel)
  return {
    v = 1,
    name = UnitName("player"),
    realm = GetRealmName and GetRealmName() or "",
    class = classFile,
    race = raceFile,
    level = UnitLevel("player"),
    guild = guild,
    ilvl = equipped and math.floor(equipped * 10 + 0.5) / 10 or nil,
    ts = time(),
    gear = readGear(),
    talents = readTalents(),
    profs = readProfessions(),
    recipes = db.recipes,
    rt = db.recipeIdType or ((C_TradeSkillUI and C_TradeSkillUI.GetAllRecipeIDs) and "spell" or "item"),
  }
end

local function exportCode()
  return "AEGIS1:" .. base64(toJSON(buildPayload()))
end

---------------------------------------------------------------------------
-- Fenêtre de copie


-- ───────── Partage des fiches dans la guilde (canal addon invisible) ─────────
-- Chaque joueur qui a l'addon envoie sa fiche aux membres connectés qui l'ont aussi
-- (à la connexion, et quand il ouvre un métier). Un officier récupère ainsi les fiches de tous
-- et les exporte d'un coup avec /aegis fiches, pour les coller sur le site.
local SHARE_PREFIX = "AEGISF"
local CHUNK = 200
local SEND_GAP = 1.2            -- secondes entre deux messages (anti-limitation du jeu)
local AUTO_MIN_GAP = 6 * 3600   -- au plus un envoi automatique toutes les 6 h si rien n'a changé

if C_ChatInfo and C_ChatInfo.RegisterAddonMessagePrefix then pcall(C_ChatInfo.RegisterAddonMessagePrefix, SHARE_PREFIX)
elseif RegisterAddonMessagePrefix then pcall(RegisterAddonMessagePrefix, SHARE_PREFIX) end

local function sendAddon(msg, channel, target)
  if C_ChatInfo and C_ChatInfo.SendAddonMessage then return pcall(C_ChatInfo.SendAddonMessage, SHARE_PREFIX, msg, channel, target) end
  if SendAddonMessage then return pcall(SendAddonMessage, SHARE_PREFIX, msg, channel, target) end
end

local function sharedDB()
  AegisRosterDB = AegisRosterDB or {}
  AegisRosterDB.guildFiches = AegisRosterDB.guildFiches or {}
  return AegisRosterDB.guildFiches
end

local queue, sending = {}, false
local function pump()
  if #queue == 0 then sending = false; return end
  sending = true
  local m = table.remove(queue, 1)
  if not (InCombatLockdown and InCombatLockdown()) then sendAddon(m.msg, m.channel, m.target)
  else table.insert(queue, 1, m) end
  C_Timer.After(SEND_GAP, pump)
end

local function queueCode(code, channel, target)
  local n = math.ceil(#code / CHUNK)
  local id = tostring(math.random(1000, 9999))
  for i = 1, n do
    queue[#queue + 1] = { msg = "D|" .. id .. "|" .. i .. "|" .. n .. "|" .. code:sub((i - 1) * CHUNK + 1, i * CHUNK), channel = channel, target = target }
  end
  if not sending then pump() end
end

local lastShared = { at = 0, len = 0, rec = 0 }
local function recipeCount()
  local n = 0
  for _, l in pairs(store().recipes or {}) do n = n + #l end
  return n
end

local function shareMine(force, channel, target)
  if not IsInGuild() then return end
  local ok, code = pcall(exportCode)
  if not ok or not code then return end
  local rec = recipeCount()
  local changed = rec ~= lastShared.rec or math.abs(#code - lastShared.len) > 40
  if not force and not changed and time() - lastShared.at < AUTO_MIN_GAP then return end
  lastShared = { at = time(), len = #code, rec = rec }
  queueCode(code, channel or "GUILD", target)
end

local shareTimer = false
local function scheduleShare()
  if shareTimer then return end
  shareTimer = true
  C_Timer.After(15, function() shareTimer = false; shareMine(false) end)
end

-- Réception : on recolle les morceaux puis on garde la dernière fiche de chaque joueur
local partial = {}
local shareEv = CreateFrame("Frame")
shareEv:RegisterEvent("CHAT_MSG_ADDON")
shareEv:RegisterEvent("PLAYER_ENTERING_WORLD")
shareEv:SetScript("OnEvent", function(_, event, prefix, text, channel, sender)
  if event == "PLAYER_ENTERING_WORLD" then
    C_Timer.After(30, function() shareMine(false) end)
    return
  end
  if prefix ~= SHARE_PREFIX or type(text) ~= "string" or isSecret(text) or isSecret(sender) then return end
  local who = shortName(sender)
  if not who or who == shortName(UnitName("player")) then return end
  if text == "R" then
    -- un officier demande les fiches : on répond après un délai aléatoire pour étaler les envois
    C_Timer.After(math.random(1, 20), function() shareMine(true, "WHISPER", sender) end)
    return
  end
  local id, i, n, chunk = text:match("^D|(%d+)|(%d+)|(%d+)|(.*)$")
  if not id then return end
  i, n = tonumber(i), tonumber(n)
  local key = who .. ":" .. id
  local p = partial[key] or { n = n, got = 0, parts = {}, at = time() }
  partial[key] = p
  if not p.parts[i] then p.parts[i] = chunk; p.got = p.got + 1 end
  if p.got >= p.n then
    local code = table.concat(p.parts)
    partial[key] = nil
    if code:sub(1, 7) == "AEGIS1:" then sharedDB()[who] = { code = code, at = time() } end
  end
end)

local function runFiches(debug)
  local db = sharedDB()
  local names = {}
  for name in pairs(db) do names[#names + 1] = name end
  table.sort(names)
  if debug then
    say(#names .. " fiche(s) reçue(s) de la guilde :")
    for _, n in ipairs(names) do say("  " .. n .. " · " .. date("%d/%m %Hh%M", db[n].at) .. " · " .. #db[n].code .. " caractères") end
    return
  end
  if InCombatLockdown() then say("impossible en combat."); return end
  local codes = {}
  local ok, mine = pcall(exportCode)
  if ok and mine then codes[1] = mine end
  for _, n in ipairs(names) do codes[#codes + 1] = db[n].code end
  showExport(table.concat(codes, "\n"),
    string.format("%d fiche(s) : la tienne + %d reçue(s) des joueurs de la guilde qui ont l'addon.", #codes, #names),
    "Ctrl+C, puis colle sur le site : onglet Roster → Envoyer ma fiche (toutes les fiches sont importées d'un coup).")
end

local function requestFiches()
  if not IsInGuild() then say("tu n'es pas en guilde."); return end
  sendAddon("R", "GUILD")
  say("demande envoyée aux membres connectés qui ont l'addon. Les fiches arrivent dans la minute : tape ensuite /aegis fiches.")
end

local ficheEv = CreateFrame("Frame")
for _, e in ipairs({ "TRADE_SKILL_SHOW", "TRADE_SKILL_LIST_UPDATE", "TRADE_SKILL_DATA_SOURCE_CHANGED", "CRAFT_SHOW", "CRAFT_UPDATE" }) do
  pcall(ficheEv.RegisterEvent, ficheEv, e)
end
ficheEv:SetScript("OnEvent", function(_, event)
  if event == "CRAFT_SHOW" or event == "CRAFT_UPDATE" then
    pcall(scanCrafts)
  else
    C_Timer.After(0.5, function() pcall(scanRecipes); scheduleShare() end)
  end
end)

local function runFiche(debug)
  if InCombatLockdown() then say("impossible en combat."); return end
  if debug then
    local ok, p = pcall(buildPayload)
    if not ok then say("erreur : " .. tostring(p)); return end
    local nRec = 0
    for prof, list in pairs(p.recipes or {}) do nRec = nRec + #list; say("  recettes " .. prof .. " : " .. #list) end
    say(string.format("fiche : %s niv %s %s · %d objets · %d arbres de talents · %d métiers · %d recettes",
      tostring(p.name), tostring(p.level), tostring(p.class), #p.gear, #p.talents.trees, #p.profs, nRec))
    local ls = store().lastScan
    if ls then
      say(string.format("dernière fenêtre de métier lue : %s via %s (%d recettes dans la liste, %d apprises) le %s",
        tostring(ls.prof), tostring(ls.api), ls.total or 0, ls.learned or 0, date("%d/%m à %Hh%M", ls.at)))
    else
      say("aucune fenêtre de métier lue pour l'instant : ouvre la fenêtre d'un métier (ex. Alchimie) puis refais /aegis fiche debug.")
    end
    return
  end
  local ok, code = pcall(exportCode)
  if not ok then say("erreur pendant l'export de la fiche : " .. tostring(code)); return end
  showExport(code, "Fiche de " .. tostring(UnitName("player")) .. " (équipement, talents, métiers, recettes).",
    "Ctrl+C, puis colle sur le site : onglet Roster → Envoyer ma fiche.")
end

SLASH_AEGISROSTER1 = "/aegis"
SlashCmdList.AEGISROSTER = function(msg)
  msg = strlower(strtrim(msg or ""))
  if msg == "help" or msg == "?" or msg == "aide" then
    say("/aegis = ton groupe ou raid  |  /aegis guilde = toute la guilde  |  /aegis guilde on = connectés  |  /aegis fiche = ta fiche pour le site  |  /aegis fiches maj puis /aegis fiches = les fiches de toute la guilde  |  /aegis debug = diagnostic")
    return
  end
  if msg == "guilde" or msg == "guild" or msg == "guilde all" or msg == "guild all" then return runGuild(false) end
  if msg == "guilde on" or msg == "guild on" then return runGuild(true) end
  if msg == "fiche" or msg == "site" then return runFiche(false) end
  if msg == "fiche debug" or msg == "site debug" then return runFiche(true) end
  if msg == "fiches" or msg == "fiches guilde" then return runFiches(false) end
  if msg == "fiches debug" then return runFiches(true) end
  if msg == "fiches maj" or msg == "fiches demander" then return requestFiches() end

  if msg == "debug" then
    local okId, clubId = pcall(C_Club and C_Club.GetGuildClubId or function() end)
    local ci = okId and clubId and C_Club.GetClubInfo and C_Club.GetClubInfo(clubId)
    local a, aOff, aMiss = guildFromClub(false)
    local b = guildFromRoster(false)
    local _, itype = IsInInstance()
    say(string.format("instance=%s | guilde=%s | club=%s type=%s nom=%s | C_Club=%s (manquants %s) | ancienne API=%d | total=%d | copie=%s",
      tostring(itype), tostring(GetGuildInfo("player")), tostring(clubId), tostring(ci and ci.clubType), tostring(ci and ci.name),
      a and #a or "nil", tostring(aMiss), #b, GetNumGuildMembers() or 0,
      AegisRosterDB.guild and date("%d/%m %Hh%M", AegisRosterDB.guild.at) or "aucune"))
    return
  end

  if msg == "" or msg == "raid" or msg == "groupe" then
    if InCombatLockdown() then say("impossible en combat."); return end
    local kind, list = exportGroup()
    if #list == 0 then say("personne à exporter."); return end
    local label = ({ R = "Raid", P = "Groupe", S = "Solo" })[kind]
    showExport(makeText(kind, list), label .. " : " .. #list .. " personnage(s)")
    return
  end
  say("commande inconnue. Tape /aegis aide")
end

-- Pré-charge la liste de guilde et garde une copie à jour (hors BG)
local loader = CreateFrame("Frame")
local pending = false
loader:RegisterEvent("PLAYER_ENTERING_WORLD")
loader:RegisterEvent("GUILD_ROSTER_UPDATE")
loader:SetScript("OnEvent", function(_, event)
  if not IsInGuild() then return end
  if event == "PLAYER_ENTERING_WORLD" then
    if SetGuildRosterShowOffline then SetGuildRosterShowOffline(true) end
    requestRoster()
  elseif not pending and not inPvP() then
    pending = true
    C_Timer.After(10, function() pending = false; snapshotGuild() end) -- au plus une copie toutes les 10 s
  end
end)
