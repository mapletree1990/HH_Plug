/*!
 * Transport pricing: Load & tip details for HireHop
 * Version 0.3.10 (the suggested day is orange in the calendar)
 *
 * Adds a "Load & tip details" section to the Edit labour item popup on a job's
 * supplying list, prices the journey from the haulier's rate sheet
 * (September 2025 to August 2026) and can put the client price into the item.
 *
 * Install: Settings > Company Settings > Plugins, add this file's https URL.
 * After every change to this file, bump the ?v= number on that URL.
 * To load a page without plugins for debugging, add ?no_plugins=1 to its address.
 */
(function (root) {
  "use strict";

  // ------------------------------------------------------------------ SETTINGS
  var CFG = {
    markup: 0.30,                       // our markup on the haulier's cost
    mileRound: 0,                       // round the miles up to the next N before pricing; 0 = exact miles
    mileageRoundTo: 5,                  // the haulier keeps mileage jobs to a round figure: base + miles, rounded up to the next £5; 0 = exact
    businessStart: "07:00",             // the haulier's business hours, Monday to Friday
    businessEnd: "18:00",
    field: "tpx_load_tip",              // custom field holding the saved details
    fieldLoad: "tpx_load",              // text version of the load, for documents
    fieldTip: "tpx_tip"                 // text version of the tip, for documents
  };

  // Vehicle order matches the columns of the zone table below.
  var VEHICLES = [
    { id: "lwb",   label: "LWB Van",                    van: true,  perMile: 2.25, base: 50,  ooh: 35,  hold: 75,  match: /\blwb\b|long\s*wheel/i },
    { id: "xlwb",  label: "XLWB Van",                   van: true,  perMile: 2.25, base: 50,  ooh: 35,  hold: 75,  match: /\bxlwb\b|\belwb\b|extra\s*long|jumbo/i },
    { id: "luton", label: "Luton Tail Lift",            van: true,  perMile: 2.5,  base: 100, ooh: 35,  hold: 75,  match: /luton/i },
    { id: "14t",   label: "Small Truck (12/14 Tonner)", van: false, perMile: 2.5,  base: 445, ooh: 100, hold: 150, match: /\b1[24]\s*-?\s*t(on|onne|onner)?\b|small\s*truck/i },
    { id: "18t",   label: "Medium Truck (18 Tonner)",   van: false, perMile: 2.5,  base: 545, ooh: 100, hold: 150, match: /\b18\s*-?\s*t(on|onne|onner)?\b|med(ium)?\s*truck/i },
    { id: "26t",   label: "Large Truck (26 Tonner)",    van: false, perMile: 2.5,  base: 645, ooh: 150, hold: 150, match: /\b26\s*-?\s*t(on|onne|onner)?\b|large\s*truck/i },
    { id: "30ft",  label: "Artic 30ft Urban",           van: false, perMile: 2.5,  base: 645, ooh: 150, hold: 150, match: /urban|\b30\s*ft\b/i },
    { id: "45ft",  label: "Artic 45ft Standard",        van: false, perMile: 2,    base: 695, ooh: 150, hold: 150, match: /\b45\s*ft\b|artic/i }
  ];

  // London & M25 sheet: price per postcode district for
  // [LWB, XLWB, Luton, 12/14t, 18t, 26t, 30ft urban, 45ft artic].
  var ZONES = {
    "AL2":[160,185,210,575,675,775,775,825], "BR1":[100,125,150,445,545,645,645,695], "BR2":[100,125,150,445,545,645,645,695], "BR3":[100,125,150,445,545,645,645,695],
    "BR4":[110,135,160,445,545,645,645,695], "BR5":[105,130,155,445,545,645,645,695], "BR6":[110,135,160,445,545,645,645,695], "BR7":[105,130,155,445,545,645,645,695],
    "BR8":[110,135,160,445,545,645,645,695], "CM13":[165,190,215,595,695,795,795,845], "CM14":[165,190,215,595,695,795,795,845], "CM16":[165,190,215,620,720,820,820,870],
    "CR0":[52.25,77.25,102.25,445,545,645,645,695], "CR2":[54,79,104,445,545,645,645,645], "CR3":[59.25,84.25,109.25,445,545,645,645,695], "CR4":[52.25,77.25,102.25,445,545,645,645,695],
    "CR5":[55.75,80.75,105.75,445,545,645,645,695], "CR6":[59.25,84.25,109.25,445,545,645,645,695], "CR7":[52.25,77.25,102.25,445,545,645,645,695], "CR8":[54,79,104,445,545,645,645,695],
    "CR9":[52.25,77.25,102.25,445,545,645,645,695], "DA1":[125,150,175,495,595,695,695,745], "DA2":[125,150,175,495,595,695,695,745], "DA5":[110,135,160,495,595,695,695,745],
    "DA6":[115,140,165,495,595,695,695,745], "DA7":[120,145,170,495,595,695,695,745], "DA8":[125,150,175,495,595,695,695,745], "DA14":[110,135,160,495,595,695,695,745],
    "DA15":[110,135,160,495,595,695,695,745], "DA16":[115,140,165,495,595,695,695,745], "DA17":[115,140,165,495,595,695,695,745], "DA18":[125,150,175,495,595,695,695,745],
    "E1":[120,145,170,445,545,645,645,695], "E1W":[120,145,170,445,545,645,645,695], "E2":[120,145,170,495,595,695,695,745], "E3":[120,145,170,495,595,695,695,745],
    "E4":[145,170,195,545,645,745,745,795], "E5":[125,150,175,495,595,695,695,745], "E6":[125,150,175,495,595,695,695,745], "E7":[125,150,175,495,595,695,695,745],
    "E8":[120,145,170,495,595,695,695,745], "E9":[115,140,165,495,595,695,695,745], "E10":[125,150,175,495,595,695,695,745], "E11":[135,160,185,545,645,745,745,795],
    "E12":[120,145,170,545,645,745,745,795], "E13":[120,145,170,495,595,695,695,745], "E14":[135,160,185,495,595,695,695,745], "E15":[135,160,185,495,595,695,695,745],
    "E16":[135,160,185,495,595,695,695,745], "E17":[145,170,195,545,645,745,745,795], "E18":[135,160,185,545,645,745,745,795], "E20":[135,160,185,495,595,695,695,745],
    "EC1":[110,135,160,445,545,645,645,695], "EC2":[110,135,160,445,545,645,645,695], "EC3":[110,135,160,445,545,645,645,695], "EC4":[110,135,160,445,545,645,645,695],
    "EN1":[145,170,195,575,675,775,775,820], "EN2":[145,170,195,575,675,775,775,820], "EN3":[145,170,195,575,675,775,775,820], "EN4":[145,170,195,575,675,775,745,820],
    "EN5":[145,170,195,575,675,775,745,820], "EN6":[145,170,195,575,675,775,745,820], "EN7":[150,175,200,675,675,775,745,820], "EN8":[150,175,200,575,675,775,745,820],
    "EN9":[150,175,200,575,675,775,745,820], "HA0":[125,150,175,445,545,645,645,695], "HA1":[125,150,175,445,545,645,645,695], "HA2":[130,155,180,470,570,670,670,720],
    "HA3":[135,160,185,495,595,695,695,745], "HA4":[140,165,190,495,595,695,695,745], "HA5":[140,165,190,495,595,695,695,745], "HA6":[150,175,200,545,645,745,745,795],
    "HA7":[140,165,190,545,645,745,745,795], "HA8":[140,165,190,545,645,745,745,795], "HA9":[125,150,175,445,545,645,645,695], "IG1":[155,180,205,545,645,745,745,795],
    "IG2":[150,175,200,570,670,770,770,820], "IG3":[150,175,200,570,670,770,770,820], "IG4":[150,175,200,545,645,745,745,795], "IG5":[150,175,200,570,670,770,770,820],
    "IG6":[155,180,205,570,670,770,770,820], "IG7":[160,185,210,595,695,795,795,845], "IG8":[145,170,195,545,645,745,745,795], "IG9":[160,185,210,570,670,770,770,820],
    "IG10":[160,185,210,570,670,770,770,820], "IG11":[145,170,195,545,645,745,745,795], "KT1":[52.25,77.25,102.25,445,545,645,645,695], "KT2":[52.25,77.25,102.25,445,545,645,645,695],
    "KT3":[52.25,77.25,102.25,445,545,645,645,695], "KT4":[52.25,77.25,102.25,445,545,645,645,695], "KT5":[54,79,104,445,545,645,645,695], "KT6":[55.75,80.75,105.75,445,545,645,645,695],
    "KT7":[57.5,82.5,107.5,445,545,645,645,695], "KT8":[70,95,120,445,545,645,645,695], "KT9":[65,90,115,445,545,645,645,695], "KT10":[75,100,125,445,545,645,645,695],
    "KT11":[75,100,125,445,545,645,645,695], "KT12":[75,100,125,445,545,645,645,595], "KT13":[90,115,140,445,545,645,645,695], "KT17":[70,95,120,445,545,645,645,695],
    "KT18":[70,95,120,445,545,645,645,695], "KT19":[70,95,120,445,545,645,645,695], "KT20":[80,105,130,445,545,645,645,695], "KT21":[80,105,130,445,545,645,645,695],
    "KT22":[80,105,130,445,545,645,645,695], "N1":[115,140,165,445,545,645,645,695], "N2":[130,155,180,545,645,745,745,795], "N3":[130,155,180,545,645,745,745,795],
    "N4":[130,155,180,495,595,695,695,745], "N5":[120,145,170,495,595,695,695,745], "N6":[120,145,170,545,645,745,745,795], "N7":[120,145,170,495,595,695,695,745],
    "N8":[120,145,170,545,645,745,745,795], "N9":[145,170,195,575,675,775,775,820], "N10":[135,160,185,545,645,745,745,795], "N11":[135,160,185,545,645,745,745,795],
    "N12":[135,160,185,545,645,745,745,795], "N13":[135,160,185,545,645,745,745,795], "N14":[135,160,185,575,675,775,775,820], "N15":[125,150,175,495,595,695,695,745],
    "N16":[120,145,170,495,595,695,695,745], "N17":[135,160,185,545,645,745,745,795], "N18":[145,170,195,545,645,745,745,795], "N19":[120,145,170,495,595,695,695,745],
    "N20":[145,170,195,575,675,775,775,820], "N21":[145,170,195,575,675,775,775,820], "N22":[145,170,195,545,645,745,745,795], "NW1":[110,135,160,445,545,645,645,695],
    "NW2":[135,160,185,495,595,695,695,745], "NW3":[115,140,165,470,570,670,670,720], "NW4":[120,145,170,495,595,695,695,745], "NW5":[115,140,165,445,545,645,645,695],
    "NW6":[115,140,165,470,570,670,670,720], "NW7":[120,145,170,495,595,696,695,745], "NW8":[110,135,160,445,545,645,645,695], "NW9":[135,160,185,495,595,695,695,745],
    "NW10":[110,135,160,445,545,645,645,695], "NW11":[130,155,180,495,595,695,695,745], "RH1":[80,105,130,445,545,645,645,695], "RH2":[85,110,135,445,545,645,645,695],
    "RH8":[85,110,135,445,545,645,645,695], "RH9":[85,110,135,445,545,645,645,695], "RM1":[155,180,205,570,670,770,770,820], "RM2":[155,180,205,570,670,770,770,820],
    "RM3":[160,185,210,570,670,770,770,820], "RM4":[160,185,210,570,670,770,770,820], "RM5":[165,190,215,570,670,770,770,820], "RM6":[150,175,200,595,695,795,795,845],
    "RM7":[150,175,200,595,695,795,795,845], "RM8":[150,175,200,595,695,795,795,845], "RM9":[150,175,200,570,670,770,770,820], "RM10":[150,175,200,570,670,770,770,820],
    "RM11":[150,175,200,570,670,770,770,820], "RM12":[150,175,200,570,670,770,770,820], "RM13":[150,175,200,570,670,770,770,820], "RM14":[155,180,205,570,670,770,770,820],
    "RM15":[155,180,205,570,670,770,770,820], "RM19":[155,180,205,570,670,770,770,820], "RM20":[150,175,200,570,670,770,770,820], "SE1":[110,135,160,445,545,645,645,695],
    "SE2":[145,170,195,495,595,695,695,745], "SE3":[130,155,180,495,595,695,695,745], "SE4":[115,140,165,495,595,695,695,745], "SE5":[100,125,150,445,545,645,645,696],
    "SE6":[100,125,150,445,545,645,645,695], "SE7":[110,135,160,445,545,645,645,695], "SE8":[110,135,160,445,545,645,645,695], "SE9":[130,155,180,495,595,695,695,745],
    "SE10":[135,160,185,495,595,695,695,745], "SE11":[100,125,150,445,545,645,645,695], "SE12":[115,140,165,445,545,645,645,695], "SE13":[115,140,165,445,545,645,645,695],
    "SE14":[115,140,165,445,545,645,645,695], "SE15":[110,135,160,445,545,645,645,695], "SE16":[110,135,160,445,545,645,645,695], "SE17":[100,125,150,445,545,645,645,695],
    "SE18":[145,170,195,495,595,695,695,745], "SE19":[100,125,150,445,545,645,645,695], "SE20":[100,125,150,445,545,645,645,695], "SE21":[100,125,150,445,545,645,645,695],
    "SE22":[100,125,150,445,545,645,645,695], "SE23":[80,105,130,445,545,645,645,695], "SE24":[80,105,130,445,545,645,645,695], "SE25":[80,105,130,445,545,645,645,695],
    "SE26":[80,105,130,445,545,645,645,695], "SE27":[80,105,130,445,545,645,645,695], "SE28":[145,170,195,495,595,695,695,745], "SL0":[155,180,205,495,595,695,695,745],
    "SL9":[155,180,205,495,595,696,695,745], "SM1":[52.25,77.25,102.25,445,545,645,645,695], "SM2":[52.25,77.25,102.25,445,545,645,645,695], "SM3":[52.25,77.25,102.25,445,545,645,645,695],
    "SM4":[52.25,77.25,102.25,445,545,645,645,695], "SM5":[52.25,77.25,102.25,445,545,645,645,695], "SM6":[52.25,77.25,102.25,445,545,645,645,695], "SM7":[55.75,80.75,105.75,445,545,645,645,696],
    "SW1":[110,135,160,445,545,645,645,695], "SW2":[80,105,130,445,545,645,645,695], "SW3":[100,125,150,445,545,645,645,695], "SW4":[80,105,130,445,545,645,645,695],
    "SW5":[100,125,150,445,545,645,645,695], "SW6":[95,120,145,445,545,645,645,695], "SW7":[100,125,150,445,545,645,645,695], "SW8":[80,105,130,445,545,645,645,695],
    "SW9":[80,105,130,445,545,645,645,695], "SW10":[95,120,145,445,545,645,645,695], "SW11":[75,100,125,445,545,645,645,695], "SW12":[75,100,125,445,545,645,645,695],
    "SW13":[75,100,125,445,545,645,645,695], "SW14":[75,100,125,445,545,645,645,695], "SW15":[75,100,125,445,545,645,645,695], "SW16":[65,90,115,445,545,645,645,695],
    "SW17":[60,85,110,445,545,645,645,695], "SW18":[60,85,110,445,545,645,645,695], "SW19":[45,70,95,445,545,645,645,695], "SW20":[45,70,95,445,545,645,645,695],
    "TN14":[155,180,205,545,645,745,745,795], "TN16":[155,180,205,545,645,745,745,795], "TW1":[90,115,140,445,545,645,645,695], "TW2":[90,115,140,445,545,645,645,695],
    "TW3":[110,135,160,445,545,645,645,695], "TW4":[100,125,150,445,545,645,645,695], "TW5":[115,140,165,445,545,645,645,695], "TW6":[120,145,170,445,545,645,645,695],
    "TW7":[110,135,160,445,545,645,645,695], "TW8":[105,130,155,445,545,645,645,695], "TW9":[90,115,140,445,545,645,645,695], "TW10":[70,95,120,445,545,645,645,695],
    "TW11":[90,115,140,445,545,645,645,695], "TW12":[95,120,145,445,545,645,645,695], "TW13":[100,125,150,445,545,645,645,695], "TW14":[105,130,155,445,545,645,645,695],
    "TW15":[100,125,150,445,545,645,645,695], "TW16":[100,125,150,445,545,645,645,695], "TW17":[110,135,160,445,545,645,645,695], "TW18":[110,135,160,445,545,645,645,695],
    "TW19":[110,135,160,445,545,645,645,695], "TW20":[130,155,180,445,545,645,645,695], "UB1":[135,160,185,495,595,695,695,745], "UB2":[135,160,185,495,595,695,695,745],
    "UB3":[135,160,185,495,595,695,695,745], "UB4":[140,165,190,495,595,695,695,745], "UB5":[135,160,185,495,595,695,695,745], "UB6":[135,160,185,495,595,695,695,745],
    "UB7":[145,170,195,495,595,695,695,745], "UB8":[145,170,195,495,595,695,695,745], "UB9":[150,175,200,495,595,695,695,745], "UB10":[145,170,195,495,595,695,695,745],
    "UB11":[145,170,195,495,595,695,695,745], "W1":[110,135,160,445,545,645,645,695], "W2":[110,135,160,445,545,645,645,695], "W3":[110,135,160,445,545,645,645,695],
    "W4":[100,125,150,445,545,645,645,695], "W5":[110,135,160,445,545,645,645,695], "W6":[100,125,150,445,545,645,645,695], "W7":[115,140,165,445,545,645,645,695],
    "W8":[110,135,160,445,545,645,645,695], "W9":[110,135,160,445,545,645,645,695], "W10":[110,135,160,445,545,645,645,695], "W11":[110,135,160,445,545,645,645,695],
    "W12":[110,135,160,445,545,645,645,695], "W13":[115,140,165,445,545,645,645,695], "W14":[100,125,150,445,545,645,645,695], "WC1":[110,135,160,445,545,645,645,695],
    "WC2":[110,135,160,445,545,645,645,695], "WD2":[145,170,195,545,645,745,745,795], "WD3":[145,170,195,545,645,745,745,795], "WD4":[160,185,210,570,670,770,770,820],
    "WD5":[155,180,205,570,670,770,770,820], "WD6":[145,170,195,545,645,745,745,795], "WD7":[160,185,210,570,670,770,770,820], "WD17":[155,180,205,545,645,745,745,795],
    "WD18":[145,170,195,545,645,745,745,795], "WD19":[145,170,195,545,645,745,745,795], "WD23":[145,170,195,545,645,745,745,795], "WD24":[160,185,210,545,645,745,745,795],
    "WD25":[155,180,205,545,645,745,745,795]
  };

  // Central London districts: van jobs between two of these are base price + 50%.
  var CENTRAL = ["W1", "WC1", "WC2", "EC1", "EC2", "EC3", "EC4", "SW1", "SE1", "N1", "NW1"];

  // ------------------------------------------------------------------- PRICING
  function vehicle(id) {
    for (var i = 0; i < VEHICLES.length; i++) if (VEHICLES[i].id === id) return VEHICLES[i];
    return null;
  }
  function vehicleIndex(id) {
    for (var i = 0; i < VEHICLES.length; i++) if (VEHICLES[i].id === id) return i;
    return -1;
  }
  // Longest vehicle name wins, so "XLWB" is not read as "LWB".
  function detectVehicle(title) {
    title = String(title || "");
    var order = ["xlwb", "lwb", "luton", "14t", "18t", "26t", "30ft", "45ft"];
    for (var i = 0; i < order.length; i++) if (vehicle(order[i]).match.test(title)) return order[i];
    return "";
  }
  // "Unit 1, London, EC1A 1BB" gives { outward: "EC1A", full: "EC1A 1BB" }.
  function postcode(address) {
    var a = String(address || "").toUpperCase();
    var m = a.match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/);
    if (m) return { outward: m[1], full: m[1] + " " + m[2] };
    var all = a.match(/\b[A-Z]{1,2}\d{1,2}[A-Z]?\b/g);
    if (all) return { outward: all[all.length - 1], full: "" };
    return { outward: "", full: "" };
  }
  // EC2A, W1T and SW1A are priced as EC2, W1 and SW1.
  function zoneKey(outward) {
    if (!outward) return "";
    if (ZONES.hasOwnProperty(outward)) return outward;
    var cut = outward.replace(/[A-Z]$/, "");
    return ZONES.hasOwnProperty(cut) ? cut : "";
  }
  function round2(n) { return Math.round((n + 1e-9) * 100) / 100; }

  /**
   * job: { vehicle, from, to, miles, ooh: number|0, hold: number|0 }
   * Returns { ok, error, needMiles, method, lines:[{label,value}], cost, client }.
   */
  function price(job) {
    var v = vehicle(job.vehicle), out = { ok: false, needMiles: false, lines: [], method: "", cost: 0, client: 0, error: "" };
    if (!v) { out.error = "Choose a vehicle."; return out; }
    var a = postcode(job.from), b = postcode(job.to);
    if (!a.outward && !String(job.from || "").replace(/\s/g, "")) { out.error = "Enter the load address."; return out; }
    if (!b.outward && !String(job.to || "").replace(/\s/g, "")) { out.error = "Enter the tip address."; return out; }
    var za = zoneKey(a.outward), zb = zoneKey(b.outward), col = vehicleIndex(v.id), base;

    if (za && zb) {
      base = Math.max(ZONES[za][col], ZONES[zb][col]);
      var dearer = ZONES[za][col] >= ZONES[zb][col] ? za : zb;
      out.lines.push({ label: "London & M25 zone price, " + za + " to " + zb + " (" + dearer + " rate)", value: base });
      out.method = "Zone price";
      if (v.van && CENTRAL.indexOf(za) !== -1 && CENTRAL.indexOf(zb) !== -1) {
        out.lines.push({ label: "Central London drop & collect (+50%)", value: round2(base * 0.5) });
        base = base * 1.5;
        out.method = "Central London zone price";
      }
    } else {
      var miles = parseFloat(job.miles);
      out.needMiles = true;
      out.method = "Mileage";
      if (!(miles > 0)) { out.error = "Outside the London & M25 zones: enter the miles or press Look up."; return out; }
      out.lines.push({ label: "Base charge", value: v.base });
      var step = CFG.mileRound > 0 ? CFG.mileRound : 0;
      var charged = step ? Math.ceil(miles / step - 1e-9) * step : miles;
      out.lines.push({ label: (charged !== miles ? miles.toFixed(1) + " miles charged as " + charged : miles.toFixed(1) + " miles") +
        " at £" + v.perMile.toFixed(2), value: round2(charged * v.perMile) });
      base = v.base + charged * v.perMile;
      if (CFG.mileageRoundTo > 0) {
        var rounded = Math.ceil(base / CFG.mileageRoundTo - 1e-9) * CFG.mileageRoundTo;
        if (rounded - base > 0.004) out.lines.push({ label: "Rounded up to the next £" + CFG.mileageRoundTo, value: round2(rounded - base) });
        base = rounded;
      }
    }
    var cost = base;
    if (job.ooh > 0) { out.lines.push({ label: "Out of hours", value: round2(job.ooh) }); cost += job.ooh; }
    if (job.hold > 0) { out.lines.push({ label: "Overnight hold", value: round2(job.hold) }); cost += job.hold; }
    out.cost = round2(cost);
    out.client = round2(out.cost * (1 + CFG.markup));
    out.ok = true;
    return out;
  }

  // Out of hours: any weekend time, or a weekday before 07:00 or from 18:00.
  function isOutOfHours(date, time) {
    if (!date || !time) return false;
    var d = new Date(date + "T12:00:00"), day = d.getDay();
    if (isNaN(day)) return false;
    if (day === 0 || day === 6) return true;
    return time < CFG.businessStart || time >= CFG.businessEnd;
  }
  // Does out of hours apply? Checked against the haulier's quotes from October to December 2026:
  // vans are charged out of hours AND the hold (4 quotes of 5); the one truck quote with a
  // hold (14 tonner, Sunday 06:00) was charged the hold only.
  function oohApplies(vehicleId, holdOn, loadDate, loadTime, tipDate, tipTime) {
    var v = vehicle(vehicleId);
    if (!v) return false;
    if (holdOn && !v.van) return false;
    return isOutOfHours(loadDate, loadTime) || isOutOfHours(tipDate, tipTime);
  }
  // Nights between load and tip, and what the haulier charges to hold the load.
  function holdCharge(vehicleId, loadDate, tipDate) {
    var v = vehicle(vehicleId);
    if (!v || !loadDate || !tipDate) return { nights: 0, rate: 0 };
    var a = new Date(loadDate + "T12:00:00"), b = new Date(tipDate + "T12:00:00");
    var nights = Math.round((b - a) / 86400000);
    if (!(nights > 0)) return { nights: 0, rate: 0 };
    // LWB and XLWB: a Friday to Monday hold is a flat 150.
    if ((v.id === "lwb" || v.id === "xlwb") && a.getDay() === 5 && nights === 3) return { nights: nights, rate: 150 };
    return { nights: nights, rate: nights * v.hold };
  }

  var CORE = { CFG: CFG, VEHICLES: VEHICLES, ZONES: ZONES, price: price, postcode: postcode, zoneKey: zoneKey,
    detectVehicle: detectVehicle, isOutOfHours: isOutOfHours, holdCharge: holdCharge, oohApplies: oohApplies };
  if (typeof module !== "undefined" && module.exports) { module.exports = CORE; }
  root.TPX_TRANSPORT = CORE;
  if (typeof root.jQuery === "undefined") return;

  // ------------------------------------------------------------- HIREHOP PANEL
  var $ = root.jQuery;
  function log() { if (root.console) root.console.error.apply(root.console, ["[Transport plugin]"].concat([].slice.call(arguments))); }
  function truthy(v) { return v === true || v === 1 || v === "1" || v === "true"; }
  function money(n) { return "£" + (Math.round(n * 100) / 100).toFixed(2); }
  function esc(s) { return $("<div>").text(s == null ? "" : String(s)).html(); }

  var CSS = [
    ".tpx_lt{margin:6px 0;}",
    ".tpx_lt *{box-sizing:border-box;}",
    ".tpx_lt .tpx_head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px;}",
    ".tpx_lt .tpx_head b{font-size:1em;}",
    ".tpx_lt .tpx_head .tpx_right{margin-left:auto;}",
    ".tpx_lt .tpx_body{margin-top:10px;}",
    ".tpx_lt .tpx_cols{display:flex;gap:14px;flex-wrap:wrap;}",
    ".tpx_lt .tpx_box{border:1px solid #ddd;border-radius:3px;padding:10px 12px;}",
    ".tpx_lt .tpx_cols .tpx_box{flex:1 1 280px;min-width:0;}",
    ".tpx_lt .tpx_box>b{display:block;margin-bottom:8px;}",
    ".tpx_lt .tpx_row{display:flex;align-items:center;gap:6px;margin-bottom:8px;}",
    ".tpx_lt .tpx_row:last-child{margin-bottom:0;}",
    ".tpx_lt .tpx_row>span{flex:0 0 84px;white-space:nowrap;}",
    ".tpx_lt .tpx_row input,.tpx_lt .tpx_row select{flex:1 1 0;min-width:0;}",
    ".tpx_lt .tpx_row input.tpx_time{flex:0 0 78px;}",
    ".tpx_lt .tpx_row button{flex:0 0 auto;white-space:nowrap;}",
    ".tpx_lt .tpx_new_addr{cursor:pointer;}",
    ".tpx_lt .tpx_swap{cursor:pointer;}",
    ".tpx_lt .tpx_job_contact{cursor:pointer;}",
    // The suggested day in this panel's calendars only (the calendar pop-up is shared with the rest of HireHop).
    "#ui-datepicker-div.tpx_dp td.ui-datepicker-days-cell-over a{background:#f39c12 !important;border-color:#b9770e !important;color:#000 !important;font-weight:bold !important;}",
    ".tpx_lt .tpx_contact_fill{margin:-2px 0 0 90px;}",
    ".tpx_lt .tpx_addr_text{margin:-2px 0 8px 90px;color:#555;font-size:.9em;line-height:1.4;min-height:2.8em;}",
    ".tpx_lt .tpx_addr_wrap{margin:-2px 0 8px 90px;}",
    ".tpx_lt .tpx_addr_wrap input{width:100%;}",
    ".tpx_lt .tpx_adj{margin-top:14px;}",
    ".tpx_lt .tpx_adj_row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 40px;margin-bottom:8px;}",
    ".tpx_lt .tpx_adj_row label{white-space:nowrap;}",
    ".tpx_lt .tpx_adj input[type=number]{width:90px;}",
    ".tpx_lt .tpx_note{color:#666;font-size:.9em;line-height:1.4;}",
    ".tpx_lt .tpx_result{margin-top:10px;padding-top:10px;border-top:1px solid #eee;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;}",
    ".tpx_lt .tpx_result .tpx_lines{flex:1 1 320px;color:#555;font-size:.9em;}",
    ".tpx_lt .tpx_result .tpx_total{font-weight:bold;white-space:nowrap;}",
    ".tpx_lt .tpx_err{color:#b00020;}",
    ".tpx_follow{margin:6px 0 8px;}",
    ".tpx_follow .tpx_hint{color:#666;font-size:.9em;margin-left:8px;}",
    ".tpx_follow .tpx_sync{cursor:pointer;}",
    // !important throughout: HireHop's own button styles otherwise win.
    ".tpx_follow button.tpx_sync.tpx_glow,.tpx_lt button.tpx_apply.tpx_glow{background:#f68d2e !important;background-image:none !important;color:#fff !important;border-color:#d9731a !important;outline:2px solid rgba(246,141,46,.45) !important;outline-offset:2px;animation:tpx_pulse 1.4s ease-in-out infinite !important;}",
    ".tpx_follow .tpx_hint.tpx_warn{color:#c2570c;font-weight:bold;}",
    "@keyframes tpx_pulse{0%,100%{outline-color:rgba(246,141,46,.75);}50%{outline-color:rgba(246,141,46,.15);}}"
  ].join("\n");

  function field(label, inner) { return '<div class="tpx_row"><span>' + label + ' :</span>' + inner + '</div>'; }
  // pick: true when HireHop is using its own calendar pop-up, not the browser's date box.
  function side(key, title, where, pick) {
    var date = pick
      ? '<input type="text" readonly class="tpx_date_show"><input type="hidden" class="tpx_date">'
      : '<input type="date" class="tpx_date">';
    return '<div class="tpx_box" data-side="' + key + '"><b>' + title + '</b>' +
      field(title + " date", date + '<input type="time" class="tpx_time">' +
        '<button type="button" class="tpx_clear" title="Clear the date and time">&cross;</button>') +
      field(where, '<select class="tpx_src"></select><button type="button" class="tpx_new_addr">+ New</button>') +
      '<div class="tpx_addr_text"></div>' +
      '<div class="tpx_addr_wrap" style="display:none"><input type="text" class="tpx_addr" maxlength="200" placeholder="Address with postcode"></div>' +
      field("Contact", '<input type="text" class="tpx_name" maxlength="60" placeholder="Name"><input type="text" class="tpx_phone" maxlength="30" placeholder="Phone">') +
      '<div class="tpx_contact_fill"><button type="button" class="tpx_job_contact" title="Fill in the contact name and phone number from the job">Fill from job contact</button></div>' +
      '</div>';
  }

  var methods = {
    // Build the panel once, when HireHop builds the priced item form.
    _init_priced_item_form: function () {
      this._superApply(arguments);
      try { this._tpx_build(); } catch (e) { log("build failed", e); }
    },
    edit_item: function () {
      this._superApply(arguments);
      try { this._tpx_fill(); } catch (e) { log("fill failed", e); }
    },
    new_item: function () {
      this._superApply(arguments);
      try { if (this.tpx) this.tpx.row.add(this.tpx.followRow).hide(); } catch (e) { log(e); }
    },
    save_item_params: function () {
      try { this._tpx_store(); } catch (e) { log("store failed", e); }
      return this._superApply(arguments);
    },

    _tpx_build: function () {
      var that = this, t = {};
      if (!$("#tpx_lt_css").length) $("<style>", { id: "tpx_lt_css", text: CSS }).appendTo("head");

      t.row = $("<tr>", { "class": "tpx_lt_row", style: "display:none" }).insertBefore(this.edit_dates_tr);
      var td = $("<td>", { colspan: 5, html: "<hr>" }).appendTo(t.row);   // same rule HireHop puts above its dates
      var opts = '<option value="">Not a vehicle</option>';
      $.each(VEHICLES, function (i, v) { opts += '<option value="' + v.id + '">' + esc(v.label) + '</option>'; });

      var browserDate = typeof root.use_browser_date === "function" ? !!root.use_browser_date() : true;
      t.pick = !browserDate && !!$.fn.datepicker;

      t.panel = $(
        '<div class="tpx_lt">' +
          '<div class="tpx_head">' +
            '<label><input type="checkbox" class="tpx_on"> <b>Load &amp; tip details</b></label>' +
            '<button type="button" class="tpx_swap tpx_right" title="Swap the load and tip addresses and contacts. Dates and times stay where they are.">&#8646; Swap load and tip</button>' +
          '</div>' +
          '<div class="tpx_body">' +
            '<div class="tpx_cols">' + side("load", "Load", "Load from", t.pick) + side("tip", "Tip", "Tip at", t.pick) + '</div>' +
            '<div class="tpx_box tpx_adj"><b>Price adjustments</b>' +
              '<div class="tpx_adj_row">' +
                '<label><input type="checkbox" class="tpx_ooh"> Out of hours &nbsp;+ £ <input type="number" min="0" step="0.01" class="tpx_ooh_rate"></label>' +
                '<label><input type="checkbox" class="tpx_hold"> Overnight hold &nbsp;+ £ <input type="number" min="0" step="0.01" class="tpx_hold_rate"></label>' +
              '</div>' +
              '<div class="tpx_adj_row">' +
                '<label>Vehicle : <select class="tpx_vehicle">' + opts + '</select></label>' +
                '<label class="tpx_miles_wrap">Miles : <input type="number" min="0" step="0.1" class="tpx_miles"> ' +
                  '<button type="button" class="tpx_lookup">Look up</button></label>' +
              '</div>' +
              '<div class="tpx_note">Ticked automatically from the load and tip times against the haulier\'s working hours ' +
                '(Monday to Friday, 07:00 to 18:00), and can be ticked or unticked by hand. ' +
                'On a truck an overnight hold is charged instead of out of hours; on a van both are charged. ' +
                'The rates are the haulier\'s cost and stay editable, and so does the unit price above.</div>' +
              '<div class="tpx_result"><div class="tpx_lines"></div><div class="tpx_total"></div>' +
                '<button type="button" class="tpx_apply">Use this price</button></div>' +
            '</div>' +
          '</div>' +
        '</div>').appendTo(td);

      // The update button sits under HireHop's own rule, above its dates.
      t.followRow = $('<div class="tpx_follow" style="display:none"><button type="button" class="tpx_sync">Update start/end dates</button> ' +
        '<span class="tpx_hint"></span></div>');
      var datesTd = this.edit_dates_tr.children("td").first(), rule = datesTd.children("hr").first();
      if (rule.length) t.followRow.insertAfter(rule); else t.followRow.prependTo(datesTd);

      var p = t.panel;
      t.on = p.find(".tpx_on"); t.vehicle = p.find(".tpx_vehicle");
      t.body = p.find(".tpx_body"); t.ooh = p.find(".tpx_ooh"); t.oohRate = p.find(".tpx_ooh_rate");
      t.hold = p.find(".tpx_hold"); t.holdRate = p.find(".tpx_hold_rate"); t.miles = p.find(".tpx_miles");
      t.milesWrap = p.find(".tpx_miles_wrap"); t.lookup = p.find(".tpx_lookup");
      t.lines = p.find(".tpx_lines"); t.total = p.find(".tpx_total"); t.apply = p.find(".tpx_apply");
      t.sync = t.followRow.find(".tpx_sync"); t.syncHint = t.followRow.find(".tpx_hint");
      t.side = {};
      $.each(["load", "tip"], function (i, k) {
        var box = p.find('[data-side="' + k + '"]');
        t.side[k] = { date: box.find(".tpx_date"), time: box.find(".tpx_time"), src: box.find(".tpx_src"),
          addr: box.find(".tpx_addr"), name: box.find(".tpx_name"), phone: box.find(".tpx_phone"),
          show: box.find(".tpx_date_show"), addrText: box.find(".tpx_addr_text"), addrWrap: box.find(".tpx_addr_wrap") };
        if (t.pick) t.side[k].show.datepicker({ dateFormat: "D, d MM yy", altField: t.side[k].date, altFormat: "yy-mm-dd",
          // An empty date opens on the job's dispatch date; the tip opens on the load date once there is one.
          beforeShow: function (input, inst) {
            // The calendar only re-reads an empty box when it thinks the text changed, so it is told it did;
            // otherwise it opens on whatever month it showed last time.
            if (inst && !$.trim(input.value)) inst.lastVal = null;
            if (inst && inst.dpDiv) inst.dpDiv.addClass("tpx_dp");
            var jd = $.extend({}, JOB, that.options.job_data || {}), day = function (v) {
              var m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(v == null ? "" : v));
              return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
            };
            var start = (k === "tip" && day(t.side.load.date.val())) || day(jd.JOB_DATE) || day(jd.OUT_DATE);
            return start ? { defaultDate: start } : {};
          },
          onClose: function (text, inst) { if (inst && inst.dpDiv) inst.dpDiv.removeClass("tpx_dp"); } });
      });
      t.manual = { ooh: false, hold: false };
      t.places = [];
      this.tpx = t;

      // Events
      t.swap = p.find(".tpx_swap");
      // Built the wrong way round: swap the two addresses and contacts. Dates and times stay.
      t.swap.on("click", function () {
        var a = t.side.load, b = t.side.tip;
        $.each(["src", "addr", "name", "phone"], function (i, f) { var v = a[f].val(); a[f].val(b[f].val()); b[f].val(v); });
        that._tpx_addr_view("load"); that._tpx_addr_view("tip");
        that._tpx_auto(); that._tpx_recalc(); return false;
      });
      t.on.on("change", function () { t.body.toggle(this.checked); t.swap.toggle(this.checked); t.followRow.toggle(this.checked); that._tpx_recalc(); that._tpx_sync_check(); });
      t.vehicle.on("change", function () { t.manual.ooh = t.manual.hold = false; that._tpx_auto(); that._tpx_recalc(); });
      p.find(".tpx_date,.tpx_date_show,.tpx_time").on("change", function () { that._tpx_auto(); that._tpx_recalc(); that._tpx_sync_check(); });
      p.find(".tpx_clear").on("click", function () {
        var k = $(this).closest("[data-side]").attr("data-side");
        that._tpx_set_date(k, ""); t.side[k].time.val("");
        that._tpx_auto(); that._tpx_recalc(); that._tpx_sync_check(); return false;
      });
      p.find(".tpx_new_addr").on("click", function () {
        var k = $(this).closest("[data-side]").attr("data-side");
        t.side[k].src.val("other"); t.side[k].addr.val(""); t.miles.val("");
        that._tpx_addr_view(k); t.side[k].addr.focus(); that._tpx_recalc(); return false;
      });
      p.find(".tpx_job_contact").on("click", function () {
        var k = $(this).closest("[data-side]").attr("data-side"), btn = $(this);
        var jd = $.extend({}, JOB, that.options.job_data || {}), pick = function (v) { return $.trim(String(v == null ? "" : v)); };
        var name = pick(jd.NAME) || pick(JOB && JOB.NAME), phone = pick(jd.MOBILE) || pick(jd.TELEPHONE) || pick(JOB && (JOB.MOBILE || JOB.TELEPHONE));
        if (!name && !phone) {
          btn.text("No contact on the job");
          setTimeout(function () { btn.text("Fill from job contact"); }, 2500);
          return false;
        }
        t.side[k].name.val(name.slice(0, 60)); t.side[k].phone.val(phone.slice(0, 30));
        return false;
      });
      p.find(".tpx_src").on("change", function () {
        var k = $(this).closest("[data-side]").attr("data-side"), place = t.places[parseInt(this.value, 10)];
        t.side[k].addr.val(place ? place.address : "");
        that._tpx_addr_view(k);
        if (!place) t.side[k].addr.focus();
        t.miles.val(""); that._tpx_recalc();
      });
      p.find(".tpx_addr").on("change", function () {
        var k = $(this).closest("[data-side]").attr("data-side");
        t.side[k].src.val("other"); t.miles.val(""); that._tpx_addr_view(k); that._tpx_recalc();
      });
      t.ooh.on("change", function () { t.manual.ooh = true; that._tpx_recalc(); });
      t.hold.on("change", function () { t.manual.hold = true; that._tpx_auto(); that._tpx_recalc(); });
      t.oohRate.on("change", function () { t.manual.ooh = true; that._tpx_recalc(); });
      t.holdRate.on("change", function () { t.manual.hold = true; that._tpx_recalc(); });
      t.miles.on("change", function () { that._tpx_recalc(); });
      t.lookup.on("click", function () { that._tpx_lookup(); return false; });
      t.apply.on("click", function () { that._tpx_apply(); return false; });
      t.sync.on("click", function () { that._tpx_sync(); return false; });
      // HireHop's own price boxes decide whether "Use this price" still has something to do.
      this.base_unit_price.add(this.unit_price).add(this.price_type || $()).on("change keyup", function () {
        setTimeout(function () { try { that._tpx_price_check(); } catch (e) { log(e); } }, 0);
      });
      // HireHop's own date boxes and clear buttons change what "needs updating" means.
      this.edit_dates_tr.on("change click", "input,button:not(.tpx_sync)", function () {
        setTimeout(function () { try { that._tpx_sync_check(); } catch (e) { log(e); } }, 0);
      });
      // Enter in one of our boxes should not save the whole item.
      p.on("keydown", "input", function (e) { if (e.which === 13) { $(this).trigger("change"); e.preventDefault(); e.stopPropagation(); } });
    },

    // Dates are kept as YYYY-MM-DD; with HireHop's calendar the box shown is a separate one.
    _tpx_set_date: function (k, iso) {
      var el = this.tpx.side[k], m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
      el.date.val(m ? iso : "");
      if (!this.tpx.pick) return;
      if (m) el.show.datepicker("setDate", new Date(+m[1], +m[2] - 1, +m[3])); else el.show.val("");
      el.date.val(m ? iso : "");
    },
    // A picked place shows its address as text; "Other address" shows a box to type in.
    _tpx_addr_view: function (k) {
      var el = this.tpx.side[k], other = el.src.val() === "other" || el.src.val() === null;
      el.addrWrap.toggle(other); el.addrText.toggle(!other);
      var parts = $.trim(el.addr.val()).split(/\s*,\s*/), cut = parts.length > 2 ? parts.length - 2 : parts.length;
      el.addrText.html(esc(parts.slice(0, cut).join(", ")) + (cut < parts.length ? "<br>" + esc(parts.slice(cut).join(", ")) : ""));
    },

    // Addresses offered in the "Load from" and "Tip at" lists.
    _tpx_places: function () {
      // The page's own job data, topped up with the job record read once (it carries the delivery address as text).
      var jd = $.extend({}, JOB, this.options.job_data || {}), list = [], dep = depotFor(jd);
      $.each(["VENUE", "VENUE_ADDRESS", "DELIVERY_ADDRESS", "COMPANY", "NAME", "ADDRESS"], function (i, f) {
        if ((!jd[f] || /^\d+$/.test(String(jd[f]))) && JOB && JOB[f]) jd[f] = JOB[f];
      });
      if (dep) list.push({ label: "Our depot" + (dep.name ? ": " + dep.name : ""), address: dep.address, depot: true });
      var add = function (label, name, address, job) {
        address = $.trim(String(address == null ? "" : address).replace(/\s*[\r\n]+\s*/g, ", "));
        if (!address || /^\d+$/.test(address)) return;      // blank, or an address book ID
        name = $.trim(String(name == null ? "" : name));
        list.push({ label: label, address: (name && address.indexOf(name) === -1 ? name + ", " : "") + address, job: !!job });
      };
      // The list is: our depot, the client, the job's delivery / collection address, then "Other address".
      add("Client address", jd.COMPANY || jd.NAME, jd.ADDRESS);
      add("Job delivery / collection address", jd.DELIVER_TO || jd.VENUE, jd.DELIVERY_ADDRESS || jd.VENUE_ADDRESS, true);
      return list;
    },

    // Show the panel for labour items on a job and load any saved details.
    _tpx_fill: function () {
      var t = this.tpx; if (!t) return;
      var item = this.item_edit_dlg.data("item_data") || {};
      var isJob = this.options.doc_type == 1 || this.options.doc_type == 13;
      if (!(isJob && item.kind == 4 && this.priced_edit.is(":visible") && !this.options.read_only)) {
        t.row.add(t.followRow).hide(); return;
      }
      var saved = this.get_custom_field(CFG.field), d = null;
      if (saved && typeof saved === "object" && typeof saved.value !== "undefined") saved = saved.value;
      if (typeof saved === "string" && saved) { try { d = JSON.parse(saved); } catch (e) { d = null; } }
      else if (saved && typeof saved === "object") d = saved;
      t.hadSaved = !!d;
      d = d || {};

      // Address lists
      loadJob(this.options.main_id);
      t.places = this._tpx_places();
      var o = "";
      $.each(t.places, function (i, pl) { o += '<option value="' + i + '">' + esc(pl.label) + '</option>'; });
      o += '<option value="other">Other address</option>';
      t.panel.find(".tpx_src").html(o);

      var detected = detectVehicle(item.title);
      t.vehicle.val(d.vehicle || detected);
      t.on.prop("checked", t.hadSaved ? truthy(d.on) : !!detected);
      var that = this;
      $.each(["load", "tip"], function (i, k) {
        var s = d[k] || {}, el = t.side[k];
        that._tpx_set_date(k, s.date || ""); el.time.val(s.time || "");
        el.name.val(s.name || ""); el.phone.val(s.phone || "");
        if (s.addr) {
          el.addr.val(s.addr);
          var idx = "other";
          $.each(t.places, function (n, pl) { if (pl.address === s.addr) idx = String(n); });
          el.src.val(idx);
        } else {
          // A new line loads at our depot and tips at the job's delivery address; without one, the address is typed.
          var n = -1;
          $.each(t.places, function (i, pl) { if (n < 0 && (k === "load" ? pl.depot : pl.job)) n = i; });
          if (n >= 0) { el.src.val(String(n)); el.addr.val(t.places[n].address); }
          else { el.src.val("other"); el.addr.val(""); }
        }
        that._tpx_addr_view(k);
      });
      t.miles.val(d.miles > 0 ? d.miles : "");
      t.manual.ooh = truthy(d.oohManual); t.manual.hold = truthy(d.holdManual);
      t.ooh.prop("checked", truthy(d.ooh)); t.oohRate.val(d.oohRate > 0 ? d.oohRate : "");
      t.hold.prop("checked", truthy(d.hold)); t.holdRate.val(d.holdRate > 0 ? d.holdRate : "");
      this._tpx_auto();

      t.body.toggle(t.on.prop("checked")); t.swap.toggle(t.on.prop("checked"));
      t.row.show(); t.followRow.toggle(t.on.prop("checked"));
      this._tpx_recalc();
      this._tpx_sync_check();
      // HireHop centred the popup before this panel was shown, so centre it again at its real height.
      try { if (this.item_edit_dlg.dialog("isOpen")) this.item_edit_dlg.dialog("option", "position", { my: "center", at: "center", of: root }); } catch (e) {}
    },

    // Tick out of hours and overnight hold from the times, unless set by hand.
    _tpx_auto: function () {
      var t = this.tpx, v = vehicle(t.vehicle.val()), L = t.side.load, T = t.side.tip;
      if (!v) return;
      // Hold first, because on a truck a hold is charged instead of out of hours (see oohApplies).
      if (!t.manual.hold) {
        var h = holdCharge(v.id, L.date.val(), T.date.val());
        t.hold.prop("checked", h.nights > 0); t.holdRate.val((h.nights > 0 ? h.rate : v.hold).toFixed(2));
      }
      if (!t.manual.ooh) {
        var ooh = oohApplies(v.id, t.hold.prop("checked"), L.date.val(), L.time.val(), T.date.val(), T.time.val());
        t.ooh.prop("checked", ooh); t.oohRate.val(v.ooh.toFixed(2));
      }
    },

    _tpx_job: function () {
      var t = this.tpx;
      return { vehicle: t.vehicle.val(), from: t.side.load.addr.val(), to: t.side.tip.addr.val(), miles: t.miles.val(),
        ooh: t.ooh.prop("checked") ? parseFloat(t.oohRate.val()) || 0 : 0,
        hold: t.hold.prop("checked") ? parseFloat(t.holdRate.val()) || 0 : 0 };
    },

    _tpx_recalc: function () {
      var t = this.tpx; if (!t || !t.on.prop("checked")) return;
      var r = price(this._tpx_job());
      t.result = r;
      t.milesWrap.toggle(r.needMiles || !!t.miles.val());
      if (!r.ok) {
        t.lines.html('<span class="tpx_err">' + esc(r.error) + '</span>'); t.total.text(""); t.apply.prop("disabled", true).removeClass("tpx_glow").text("Use this price"); return;
      }
      var parts = $.map(r.lines, function (l) { return esc(l.label) + " " + money(l.value); });
      t.lines.html(parts.join(" + "));
      t.total.text("Estimated cost " + money(r.cost) + "  →  Estimated charge " + money(r.client) +
        " (+" + Math.round(CFG.markup * 100) + "%)");
      t.apply.prop("disabled", !!this.unit_price.prop("disabled")).text("Use " + money(r.client) + " as the price");
      this._tpx_price_check();
    },

    // Light the price button up when the line's price is not the calculated client price.
    _tpx_price_check: function () {
      var t = this.tpx; if (!t) return;
      var r = t.result, raw = this.base_unit_price.val();
      var now = typeof root.floatval === "function" ? root.floatval(raw) : parseFloat(String(raw).replace(/[^0-9.\-]/g, ""));
      var differs = !!(t.on.prop("checked") && r && r.ok && !this.unit_price.prop("disabled") && Math.abs((now || 0) - r.client) > 0.005);
      t.apply.toggleClass("tpx_glow", differs);
    },

    // Put the client price into HireHop's own price boxes.
    _tpx_apply: function () {
      var t = this.tpx; if (!t.result || !t.result.ok || this.unit_price.prop("disabled")) return;
      var dec = (this.options.currency && this.options.currency.DECIMALS) || 2;
      this.base_unit_price.val(t.result.client.toFixed(dec)).trigger("change");
    },

    // Driving distance: postcodes.io for the coordinates, OSRM for the route.
    _tpx_lookup: function () {
      var that = this, t = this.tpx, a = postcode(t.side.load.addr.val()).full, b = postcode(t.side.tip.addr.val()).full;
      if (!a || !b) { t.lines.html('<span class="tpx_err">Look up needs a full postcode on both addresses. Otherwise type the miles.</span>'); return; }
      var geo = function (pc) {
        return fetch("https://api.postcodes.io/postcodes/" + encodeURIComponent(pc)).then(function (r) { return r.json(); })
          .then(function (j) { if (!j || !j.result) throw new Error("Postcode not found: " + pc); return j.result; });
      };
      t.lookup.prop("disabled", true).text("Looking up…");
      Promise.all([geo(a), geo(b)]).then(function (p) {
        return fetch("https://router.project-osrm.org/route/v1/driving/" + p[0].longitude + "," + p[0].latitude + ";" +
          p[1].longitude + "," + p[1].latitude + "?overview=false").then(function (r) { return r.json(); });
      }).then(function (j) {
        if (!j || j.code !== "Ok" || !j.routes || !j.routes.length) throw new Error("No route found");
        t.miles.val((j.routes[0].distance / 1609.34).toFixed(1)); that._tpx_recalc();
      }).catch(function (e) {
        log("distance lookup failed", e);
        t.lines.html('<span class="tpx_err">Could not look up the distance. Type the miles instead.</span>');
      }).then(function () { t.lookup.prop("disabled", false).text("Look up"); });
    },

    // What HireHop's start and end should be, going by load and tip. Null until there is a load date.
    _tpx_want: function () {
      var t = this.tpx, L = t.side.load, T = t.side.tip;
      if (!L.date.val()) return null;
      return { sd: L.date.val(), st: L.time.val() || "12:00",
        ed: T.date.val() || L.date.val(), et: T.time.val() || L.time.val() || "12:00" };
    },
    // Light the update button up when start and end no longer match load and tip.
    _tpx_sync_check: function () {
      var t = this.tpx; if (!t) return;
      var w = t.on.prop("checked") ? this._tpx_want() : null;
      var differs = !!w && (this.alt_start_date.val() !== w.sd || this.start_time.val() !== w.st ||
        this.alt_end_date.val() !== w.ed || this.end_time.val() !== w.et);
      t.sync.toggleClass("tpx_glow", differs).prop("disabled", !w);
      t.syncHint.toggleClass("tpx_warn", differs).text(!w ? "Enter a load date first" : differs ? "Start and end differ from load and tip" : "Start and end match load and tip");
    },
    // Copy load and tip into HireHop's start and end date boxes. Only ever on the button.
    _tpx_sync: function () {
      var t = this.tpx, w = t && this._tpx_want(); if (!w) return;
      var set = function (dateEl, altEl, timeEl, d, tm) {
        if (typeof root.use_browser_date === "function" && root.use_browser_date()) dateEl.val(d);
        else dateEl.datepicker("option", { minDate: null, maxDate: null }).datepicker("setDate", root.moment(d, "YYYY-MM-DD").toDate());
        altEl.val(d); timeEl.prop("disabled", false).val(tm);
      };
      set(this.start_date, this.alt_start_date, this.start_time, w.sd, w.st);
      set(this.end_date, this.alt_end_date, this.end_time, w.ed, w.et);
      this.datetime_change(null, this.edit_dates_tr);
      this._tpx_sync_check();
    },

    // Save the details into the item's custom fields, just before HireHop saves.
    _tpx_store: function () {
      var t = this.tpx; if (!t || !t.row.is(":visible")) return;
      var on = t.on.prop("checked");
      if (!on && !t.hadSaved) return;                         // nothing to save, nothing to clear
      var text = function (k) {
        var s = t.side[k], bits = [];
        if (s.date.val()) bits.push(root.moment ? root.moment(s.date.val(), "YYYY-MM-DD").format("ddd D MMM YYYY") : s.date.val());
        if (s.time.val()) bits.push(s.time.val());
        var out = bits.join(" ");
        if (s.addr.val()) out += (out ? ", " : "") + s.addr.val();
        var who = $.trim(s.name.val() + " " + s.phone.val());
        if (who) out += (out ? " (" + who + ")" : who);
        return out;
      };
      var grab = function (k) {
        var s = t.side[k];
        return { date: s.date.val(), time: s.time.val(), addr: s.addr.val(), name: s.name.val(), phone: s.phone.val() };
      };
      var r = on ? price(this._tpx_job()) : null;
      var d = { v: 2, on: on, vehicle: t.vehicle.val(),
        load: grab("load"), tip: grab("tip"), miles: parseFloat(t.miles.val()) || 0,
        ooh: t.ooh.prop("checked"), oohRate: parseFloat(t.oohRate.val()) || 0,
        hold: t.hold.prop("checked"), holdRate: parseFloat(t.holdRate.val()) || 0,
        oohManual: t.manual.ooh, holdManual: t.manual.hold,
        cost: r && r.ok ? r.cost : 0, price: r && r.ok ? r.client : 0 };
      this.save_custom_field(CFG.field, { value: JSON.stringify(d), type: "text" });
      this.save_custom_field(CFG.fieldLoad, { value: on ? text("load") : "", type: "text" });
      this.save_custom_field(CFG.fieldTip, { value: on ? text("tip") : "", type: "text" });
      // The client item note is never touched: it is for whoever is writing the quote.
    }
  };

  // Our depot is read from HireHop's own depot list (Settings > Depots), once a page; this file holds no address.
  var DEPOTS = null, depotsAsked = false;
  function loadDepots() {
    if (depotsAsked) return;
    depotsAsked = true;
    $.ajax({ url: "/modules/locations/list.php", data: { del: "false", rows: 200, page: 1 }, dataType: "json" }).done(function (r) {
      var rows = (r && (r.rows || r.data)) || [], out = [];
      if (!$.isArray(rows)) { log("depot list: not a list", r); return; }
      $.each(rows, function (i, row) {
        var d = row && row.data && typeof row.data === "object" ? row.data : {};
        var address = $.trim(String(row.ADDRESS || d.ADDRESS || "").replace(/\s*[\r\n]+\s*/g, ", "));
        if (address) out.push({ id: parseInt(row.ID || d.ID, 10), name: $.trim(String(row.DEPOT || d.DEPOT || row.NAME || d.NAME || "")), address: address });
      });
      DEPOTS = out;
    }).fail(function (x) { log("depot list could not be read", x && x.status); });
  }
  // The job's depot, else the user's, else the only depot with an address.
  function depotFor(jd) {
    if (!DEPOTS || !DEPOTS.length) return null;
    var u = root.user || {}, want = [jd.DEPOT_ID, jd.root_depot_id, u.root_depot_id, u.DEFAULT_DEPOT], found = null;
    $.each(want, function (i, id) {
      id = parseInt(id, 10);
      if (!found && id) $.each(DEPOTS, function (n, d) { if (d.id === id) found = d; });
    });
    return found || (DEPOTS.length === 1 ? DEPOTS[0] : null);
  }

  // The job record, read once a page, for the delivery address.
  var JOB = null, jobAsked = false;
  function loadJob(id) {
    id = parseInt(id, 10);
    if (jobAsked || !id) return;
    jobAsked = true;
    $.ajax({ url: "/api/job_data.php", data: { job: id }, dataType: "json" }).done(function (r) {
      if (r && typeof r === "object" && !r.error) JOB = r; else log("job record could not be read", r && r.error);
    }).fail(function (x) { log("job record could not be read", x && x.status); });
  }

  function install() {
    if (root.TPX_TRANSPORT.installed) return true;
    if (!$.custom || typeof $.custom.items === "undefined" || typeof root.user === "undefined") return false;
    $.widget("custom.items", $.custom.items, methods);
    root.TPX_TRANSPORT.installed = true;
    loadDepots();
    var m = /job\.php/i.test(root.location ? root.location.pathname : "") && /[?&]id=(\d+)/.exec(root.location.search || "");
    if (m) loadJob(m[1]);
    return true;
  }
  if (!install()) $(function () { install(); });

})(typeof window !== "undefined" ? window : this);
