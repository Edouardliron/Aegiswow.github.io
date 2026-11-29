-- AegisExport : génère un code à coller sur le site de la guilde Aegis.
-- Commandes :
--   /aegisfiche        ouvre la fenêtre avec ton code
--   /aegisfiche debug    affiche ce que l'addon a réussi à lire (utile si une partie manque)
-- Les recettes sont enregistrées quand tu ouvres la fenêtre de chaque métier : ouvre-les une fois avant /aegisfiche.
-- (/aegis est déjà pris par l'addon AegisWoW de la guilde, qui exporte le roster pour le Google Sheet.)

local ADDON = ...
AegisExportDB = AegisExportDB or {}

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
  local k = charKey()
  AegisExportDB[k] = AegisExportDB[k] or { recipes = {} }
  AegisExportDB[k].recipes = AegisExportDB[k].recipes or {}
  return AegisExportDB[k]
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
      local id, ench
      if itemString then
        local parts = { strsplit(":", itemString) }
        id = tonumber(parts[1]); ench = tonumber(parts[2])
      end
      local name = link:match("%[(.-)%]")
      local q = try(GetInventoryItemQuality, "player", slot)
      local ilvl
      if C_Item and C_Item.GetDetailedItemLevelInfo then ilvl = try(C_Item.GetDetailedItemLevelInfo, link)
      elseif GetDetailedItemLevelInfo then ilvl = try(GetDetailedItemLevelInfo, link) end
      gear[#gear + 1] = { s = slot, id = id, n = name, q = q, e = (ench and ench > 0) and ench or nil, l = ilvl }
    end
  end
  return gear
end

local function readTalents()
  local t = { trees = {} }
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
  local profName, recipes = nil, {}

  if C_TradeSkillUI and C_TradeSkillUI.GetAllRecipeIDs then
    local info = try(C_TradeSkillUI.GetBaseProfessionInfo) or try(C_TradeSkillUI.GetChildProfessionInfo)
    profName = info and (info.professionName or info.parentProfessionName)
    if (not profName or profName == "") and GetTradeSkillLine then profName = try(GetTradeSkillLine) end
    if try(C_TradeSkillUI.IsTradeSkillLinked) or try(C_TradeSkillUI.IsTradeSkillGuild) then return end
    for _, id in ipairs(try(C_TradeSkillUI.GetAllRecipeIDs) or {}) do
      local r = try(C_TradeSkillUI.GetRecipeInfo, id)
      if r and r.learned then recipes[#recipes + 1] = { id, r.name } end
    end
  elseif GetNumTradeSkills then
    profName = try(GetTradeSkillLine)
    for i = 1, (try(GetNumTradeSkills) or 0) do
      local name, kind = try(GetTradeSkillInfo, i)
      if name and kind ~= "header" then
        local link = try(GetTradeSkillItemLink, i)
        local id = link and tonumber(link:match("item:(%d+)") or link:match("enchant:(%d+)"))
        recipes[#recipes + 1] = { id or 0, name }
      end
    end
  end

  if profName and profName ~= "" and #recipes > 0 then
    db.recipes[profName] = recipes
    db.recipesAt = time()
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
    rt = (C_TradeSkillUI and C_TradeSkillUI.GetAllRecipeIDs) and "spell" or "item",
  }
end

local function exportCode()
  return "AEGIS1:" .. base64(toJSON(buildPayload()))
end

---------------------------------------------------------------------------
-- Fenêtre de copie
---------------------------------------------------------------------------
local frame
local function showFrame(code)
  if not frame then
    frame = CreateFrame("Frame", "AegisExportFrame", UIParent, "BackdropTemplate")
    frame:SetSize(520, 300)
    frame:SetPoint("CENTER")
    frame:SetFrameStrata("DIALOG")
    frame:SetMovable(true); frame:EnableMouse(true)
    frame:RegisterForDrag("LeftButton")
    frame:SetScript("OnDragStart", frame.StartMoving)
    frame:SetScript("OnDragStop", frame.StopMovingOrSizing)
    if frame.SetBackdrop then
      frame:SetBackdrop({ bgFile = "Interface\\DialogFrame\\UI-DialogBox-Background",
        edgeFile = "Interface\\DialogFrame\\UI-DialogBox-Border", tile = true, tileSize = 32, edgeSize = 32,
        insets = { left = 11, right = 12, top = 12, bottom = 11 } })
    end
    tinsert(UISpecialFrames, "AegisExportFrame")

    local title = frame:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
    title:SetPoint("TOP", 0, -18)
    title:SetText("Aegis – code de ta fiche")

    local hint = frame:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    hint:SetPoint("TOP", title, "BOTTOM", 0, -6)
    hint:SetText("Ctrl+C pour copier, puis colle-le sur le site, onglet Roster.")

    local scroll = CreateFrame("ScrollFrame", "AegisExportScroll", frame, "UIPanelScrollFrameTemplate")
    scroll:SetPoint("TOPLEFT", 24, -60)
    scroll:SetPoint("BOTTOMRIGHT", -44, 50)

    local edit = CreateFrame("EditBox", nil, scroll)
    edit:SetMultiLine(true); edit:SetMaxLetters(0)
    edit:SetFontObject(ChatFontNormal)
    edit:SetWidth(440); edit:SetAutoFocus(true)
    edit:SetScript("OnEscapePressed", function() frame:Hide() end)
    edit:SetScript("OnTextChanged", function(self, user) if user then self:SetText(frame.code); self:HighlightText() end end)
    scroll:SetScrollChild(edit)
    frame.edit = edit

    local close = CreateFrame("Button", nil, frame, "UIPanelButtonTemplate")
    close:SetSize(100, 24); close:SetPoint("BOTTOM", 0, 18)
    close:SetText("Fermer"); close:SetScript("OnClick", function() frame:Hide() end)
  end
  frame.code = code
  frame.edit:SetText(code)
  frame:Show()
  frame.edit:SetFocus()
  frame.edit:HighlightText()
end

---------------------------------------------------------------------------
-- Évènements et commande
---------------------------------------------------------------------------
local ev = CreateFrame("Frame")
ev:RegisterEvent("PLAYER_LOGIN")
for _, e in ipairs({ "TRADE_SKILL_SHOW", "TRADE_SKILL_LIST_UPDATE", "TRADE_SKILL_DATA_SOURCE_CHANGED", "CRAFT_SHOW", "CRAFT_UPDATE" }) do
  pcall(ev.RegisterEvent, ev, e)
end
ev:SetScript("OnEvent", function(_, event)
  if event == "PLAYER_LOGIN" then
    store()
    print("|cffc9a227Aegis|r : tape /aegisfiche pour obtenir le code de ta fiche du site. Ouvre d'abord chaque fenêtre de métier pour y inclure tes recettes.")
  elseif event == "CRAFT_SHOW" or event == "CRAFT_UPDATE" then
    pcall(scanCrafts)
  else
    C_Timer.After(0.5, function() pcall(scanRecipes) end)
  end
end)

SLASH_AEGISEXPORT1 = "/aegisfiche"
SLASH_AEGISEXPORT2 = "/aegisexport"
SlashCmdList.AEGISEXPORT = function(msg)
  msg = (msg or ""):lower()
  if InCombatLockdown and InCombatLockdown() then
    print("|cffc9a227Aegis|r : attends la fin du combat.")
    return
  end
  if msg == "debug" then
    local p = buildPayload()
    local nRec = 0
    for prof, list in pairs(p.recipes or {}) do nRec = nRec + #list; print("  recettes " .. prof .. " : " .. #list) end
    print(string.format("|cffc9a227Aegis|r : %s niv %s %s · %d objets · %d arbres de talents · %d métiers · %d recettes",
      tostring(p.name), tostring(p.level), tostring(p.class), #p.gear, #p.talents.trees, #p.profs, nRec))
    return
  end
  local ok, code = pcall(exportCode)
  if not ok then
    print("|cffc9a227Aegis|r : erreur pendant l'export – " .. tostring(code))
    return
  end
  showFrame(code)
end
