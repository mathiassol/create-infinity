// Create Infinity - AE2 / AdvancedAE / Mekanism balance for a Create-first world.
//
// 1. No wireless access to the ME network (no wireless terminals, no wireless access points).
//    Mekanism's Portable QIO Dashboard is removed for the same reason.
// 2. AdvancedAE's Quantum Armor and its upgrade cards are removed (flight, magnet, strength,
//    regeneration... would make Create Aeronautics and normal gear pointless).
// 3. OP pass: Digital Miner, Atomic Disassembler, MekaSuit/Meka-Tool + modules, jetpacks,
//    teleporters, Quantum Entangloporter, Free Runners and AE2's Quantum Network Bridge are
//    removed. Mekanism ore processing gives no multiplication (Create crushing always wins).
// 4. The core machines of AE2 and Mekanism need Create parts, so you have to get through
//    Create (brass, precision mechanisms, mechanical press/crafter) first.
//
// Power: there is no Mekanism Generators on purpose. Power comes from Create:
//   - AE2:      Applied Create's Kinetic Energy Acceptor (rotation -> AE power)
//   - Mekanism: Create Crafts & Additions' Alternator (rotation -> FE)
//
// Keep this list in sync with kubejs/client_scripts/hide_removed_items.js
const CI_REMOVED_ITEMS = [
  // AE2 wireless
  'ae2:wireless_terminal',
  'ae2:wireless_crafting_terminal',
  'ae2:wireless_access_point',
  'ae2:wireless_booster',
  'ae2:wireless_receiver',
  // AdvancedAE wireless + quantum armor
  'advanced_ae:wireless_quantum_crafter_terminal',
  'advanced_ae:quantum_helmet',
  'advanced_ae:quantum_chestplate',
  'advanced_ae:quantum_leggings',
  'advanced_ae:quantum_boots',
  'advanced_ae:quantum_upgrade_base',
  'advanced_ae:attack_speed_card',
  'advanced_ae:auto_feeding_card',
  'advanced_ae:auto_stock_card',
  'advanced_ae:camo_card',
  'advanced_ae:evasion_card',
  'advanced_ae:flight_card',
  'advanced_ae:flight_drift_card',
  'advanced_ae:hp_buffer_card',
  'advanced_ae:jump_height_card',
  'advanced_ae:lava_immunity_card',
  'advanced_ae:luck_card',
  'advanced_ae:magnet_card',
  'advanced_ae:night_vision_card',
  'advanced_ae:pick_craft_card',
  'advanced_ae:portable_workbench_card',
  'advanced_ae:reach_card',
  'advanced_ae:recharging_card',
  'advanced_ae:regeneration_card',
  'advanced_ae:sprint_speed_card',
  'advanced_ae:step_assist_card',
  'advanced_ae:strength_card',
  'advanced_ae:swim_speed_card',
  'advanced_ae:walk_speed_card',
  'advanced_ae:water_breathing_card',
  // AE2 Quantum Network Bridge (wireless link between networks, even across dimensions)
  'ae2:quantum_ring',
  'ae2:quantum_link',
  'ae2:quantum_entangled_singularity',
  // Mekanism wireless storage access
  'mekanism:portable_qio_dashboard',
  // Mekanism OP pass
  'mekanism:digital_miner',            // mines a whole area by itself; use Create drills
  'mekanism:atomic_disassembler',      // vein-mining super tool
  'mekanism:meka_tool',
  'mekanism:mekasuit_helmet',
  'mekanism:mekasuit_bodyarmor',
  'mekanism:mekasuit_pants',
  'mekanism:mekasuit_boots',
  'mekanism:modification_station',     // only used to install MekaSuit/Meka-Tool modules
  'mekanism:jetpack',                  // flight; use elytras and Aeronautics airships
  'mekanism:jetpack_armored',
  'mekanism:teleporter',               // teleporting skips travel and airships
  'mekanism:teleporter_frame',
  'mekanism:portable_teleporter',
  'mekanism:quantum_entangloporter',   // wireless item/fluid/power transfer; use Create logistics
  'mekanism:free_runners',             // no fall damage + step assist
  'mekanism:free_runners_armored',
]

// Whole groups of items (regex on the item id)
const CI_REMOVED_PATTERNS = [
  /^mekanism:module_/,                 // every MekaSuit / Meka-Tool module + module base
]

ServerEvents.recipes(event => {
  // ---------------------------------------------------------------- removals
  CI_REMOVED_ITEMS.forEach(id => {
    event.remove({ output: id })
    event.remove({ input: id })   // e.g. terminal upgrade/combine recipes
  })
  CI_REMOVED_PATTERNS.forEach(pattern => {
    event.remove({ output: pattern })
    event.remove({ input: pattern })
  })

  // ---------------------------------------------------------------- Mekanism ore processing cap
  // Create crushing: raw ore -> 1 crushed ore (+xp, +washing byproducts),
  //                  ore block -> 1.75 crushed ore on average.
  // Mekanism normally gives up to 5x. Now it gives NO multiplication: 1 raw ore -> 1 dust,
  // 1 ore block -> the same base amount Create guarantees, without Create's bonus chances.
  // So a Create crushing setup always gives more; Mekanism is only an alternative way to smelt.

  // 3x / 4x / 5x tiers: purifying (clumps), injecting (shards), dissolving (slurry) ores are gone
  // (no bare "/" inside [...] - KubeJS's Rhino engine ends the regex there)
  event.remove({ id: /^mekanism:processing\/[^\/]+\/(clump|shard|slurry\/dirty)\/from_(ore|raw_ore|raw_block)$/ })

  const enrich = (inputTag, inputCount, output, outputCount, name) => {
    event.custom({
      type: 'mekanism:enriching',
      input: { count: inputCount, tag: inputTag },
      output: { count: outputCount, id: output },
    }).id(`kubejs:mekanism/enriching/${name}`)
  }

  // metals (2x enrichment -> 1x)
  ;['iron', 'gold', 'copper', 'osmium', 'tin', 'lead', 'uranium'].forEach(metal => {
    event.remove({ id: `mekanism:processing/${metal}/dust/from_ore` })
    event.remove({ id: `mekanism:processing/${metal}/dust/from_raw_ore` })
    event.remove({ id: `mekanism:processing/${metal}/dust/from_raw_block` })
    enrich(`c:ores/${metal}`, 1, `mekanism:dust_${metal}`, 1, `${metal}_dust_from_ore`)
    enrich(`c:raw_materials/${metal}`, 1, `mekanism:dust_${metal}`, 1, `${metal}_dust_from_raw_ore`)
    enrich(`c:storage_blocks/raw_${metal}`, 1, `mekanism:dust_${metal}`, 9, `${metal}_dust_from_raw_block`)
  })

  // gem/dust ores: Create's guaranteed amount, without its bonus chances
  ;[
    ['coal', 'c:ores/coal', 'minecraft:coal', 1],
    ['diamond', 'c:ores/diamond', 'minecraft:diamond', 1],
    ['emerald', 'c:ores/emerald', 'minecraft:emerald', 1],
    ['quartz', 'c:ores/quartz', 'minecraft:quartz', 2],
    ['redstone', 'c:ores/redstone', 'minecraft:redstone', 6],
    ['lapis_lazuli', 'c:ores/lapis', 'minecraft:lapis_lazuli', 10],
  ].forEach(([name, tag, output, count]) => {
    event.remove({ id: `mekanism:processing/${name}/from_ore` })
    enrich(tag, 1, output, count, `${name}_from_ore`)
  })

  // ---------------------------------------------------------------- AE2 needs Create
  // ME Controller: one corner sky stone -> precision mechanism
  event.remove({ id: 'ae2:network/blocks/controller' })
  event.shaped('ae2:controller', [
    'APA',
    'FEF',
    'AFA',
  ], {
    A: 'ae2:smooth_sky_stone_block',
    F: 'ae2:fluix_crystal',
    E: 'ae2:engineering_processor',
    P: 'create:precision_mechanism',
  }).id('kubejs:ae2/controller')

  // Inscriber: piston -> Create mechanical press
  event.remove({ id: 'ae2:network/blocks/inscribers' })
  event.shaped('ae2:inscriber', [
    'IPI',
    'C I',
    'IBI',
  ], {
    I: '#c:ingots/iron',
    P: 'create:mechanical_press',
    C: '#c:ingots/copper',
    B: 'create:brass_casing',
  }).id('kubejs:ae2/inscriber')

  // ME Drive: iron -> brass, needs a brass casing
  event.remove({ id: 'ae2:network/blocks/storage_drive' })
  event.shaped('ae2:drive', [
    'BEB',
    'CHC',
    'BEB',
  ], {
    B: '#c:ingots/brass',
    E: 'ae2:engineering_processor',
    C: 'ae2:fluix_glass_cable',
    H: 'create:brass_casing',
  }).id('kubejs:ae2/drive')

  // Molecular Assembler: crafting table -> Create mechanical crafter
  event.remove({ id: 'ae2:network/crafting/molecular_assembler' })
  event.shaped('ae2:molecular_assembler', [
    'IGI',
    'AMF',
    'IGI',
  ], {
    I: '#c:ingots/iron',
    G: 'ae2:quartz_glass',
    A: 'ae2:annihilation_core',
    M: 'create:mechanical_crafter',
    F: 'ae2:formation_core',
  }).id('kubejs:ae2/molecular_assembler')

  // ---------------------------------------------------------------- Mekanism needs Create
  // Steel Casing is in almost every Mekanism machine -> one precision mechanism each
  event.remove({ id: 'mekanism:steel_casing' })
  event.shaped('mekanism:steel_casing', [
    'SPS',
    'GOG',
    'SGS',
  ], {
    S: '#c:ingots/steel',
    P: 'create:precision_mechanism',
    G: '#c:glass_blocks/cheap',
    O: '#c:ingots/osmium',
  }).id('kubejs:mekanism/steel_casing')

  // Metallurgic Infuser (the first Mekanism machine): furnaces -> brass casings
  event.remove({ id: 'mekanism:metallurgic_infuser' })
  event.shaped('mekanism:metallurgic_infuser', [
    'IBI',
    'ROR',
    'IBI',
  ], {
    I: '#c:ingots/iron',
    B: 'create:brass_casing',
    R: '#c:dusts/redstone',
    O: '#c:ingots/osmium',
  }).id('kubejs:mekanism/metallurgic_infuser')
})
