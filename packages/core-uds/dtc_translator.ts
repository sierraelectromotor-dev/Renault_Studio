/**
 * French-to-English Automotive DTC & Failure Type Translator for Renault DDT2000 / Renolink XMLs.
 *
 * Pure TypeScript, zero external dependencies, deterministic & offline-safe.
 * - Leaves already-English descriptions completely untouched.
 * - Repairs common Latin-1/UTF-8 mojibake found in legacy Renault XMLs (e.g. "sÃ©rie" -> "série").
 * - Handles full French phrases, Renault automotive acronyms (AVD/AVG/ARD/ARG, TdB, MaF, APC, FAP, DAE),
 *   and bilingual DDT2000 entries (e.g. "DI_LEFT_SIDE (Sortie Clignotant gauche)").
 */

function fixFrenchMojibake(input: string): string {
  return input
    .replace(/Ã©/g, 'é')
    .replace(/Ã¨/g, 'è')
    .replace(/Ãª/g, 'ê')
    .replace(/Ã«/g, 'ë')
    .replace(/Ã /g, 'à')
    .replace(/Ã¢/g, 'â')
    .replace(/Ã§/g, 'ç')
    .replace(/Ã´/g, 'ô')
    .replace(/Ã¹/g, 'ù')
    .replace(/Ã»/g, 'û')
    .replace(/Ã®/g, 'î')
    .replace(/Ã¯/g, 'ï')
    .replace(/Ã‰/g, 'É')
    .replace(/Ãˆ/g, 'È')
    .replace(/Ã€/g, 'À')
    .replace(/Ã‡/g, 'Ç')
    .replace(/Å“/g, 'œ')
    .replace(/â€™/g, "'");
}

/** Multi-word automotive French phrases (longest / most specific first) */
const PHRASE_RULES: Array<[RegExp, string]> = [
  // Airbag / SRS / Pretensioners / Occupant safety
  [/\bcalculateur(?:\s+airbag)?\s+[àa]\s+changer\s+(?:suite\s+[àa]\s+mise\s+[àa]\s+feu|apr[èe]s\s+maf)\b/gi, 'Control unit replacement required after deployment'],
  [/\bcalculateur\s+airbag\s+[àa]\s+changer\b/gi, 'Airbag control unit replacement required'],
  [/\b(?:mise\s+[àa]\s+feu|maf)\s+verrouill[ée]e?\s+par\s+diagnostique?\b/gi, 'Deployment locked by diagnostics'],
  [/\bbo[îi]tier\s+verrouill[ée]\s+par\s+mess+agerie\b/gi, 'Control unit locked via CAN messaging'],
  [/\bpanne\s+interne\s+calculateur\s*\(au\s+moins\s+une\s+panne\s+interne\s+d[ée]tect[ée]e\)/gi, 'Control unit internal fault (at least one internal fault detected)'],
  [/\bpanne\s+interne\s+calculateur\b/gi, 'Control unit internal fault'],
  [/\bchangement\s+[ée]tat\s+syst[èe]me\s+inhibition\s+10s\s+apr[èe]s\s+mise\s+apc\b/gi, 'Inhibition system state change 10s after ignition ON'],
  [/\bchangement\s+[ée]tat\s+cl[ée]\s+d['’]inhibition\b/gi, 'Inhibition switch state change'],
  [/\bcl[ée]\s+d['’]inhibition\b/gi, 'Passenger airbag inhibition switch'],
  [/\bconfiguration\s+lignes\s+de\s+mise\s+[àa]\s+feu\b/gi, 'Firing lines configuration'],
  [/\bconfiguration\s+c[ôo]t[ée]\s+de\s+direction\b/gi, 'Steering side (LHD/RHD) configuration'],
  [/\bc[ôo]t[ée]\s+de\s+direction\s+non\s+configur[ée]\b/gi, 'Steering side (LHD/RHD) not configured'],
  [/\bdag\s+ou\s+dad\s+non\s+programm[ée]\b/gi, 'LHD or RHD not programmed'],
  [/\bcapteur\s+de\s+d[ée]tection\s+d['’]occupant\s+si[èe]ge\s+passager\b/gi, 'Passenger seat occupant detection sensor'],
  [/\bcapteur\s+de\s+boucle\s+de\s+ceinture\s+conducteur\b/gi, 'Driver seatbelt buckle sensor'],
  [/\bcapteur\s+de\s+boucle\s+de\s+ceinture\s+passager\b/gi, 'Passenger seatbelt buckle sensor'],
  [/\bcapteur\s+position\s+si[èe]ge\s+avant\s+conducteur\b/gi, 'Front driver seat position sensor'],
  [/\bcapteur\s+position\s+si[èe]ge\s+avant\s+passager\b/gi, 'Front passenger seat position sensor'],
  [/\bcapteur\s+position\s+si[èe]ge\s+conducteur\b/gi, 'Driver seat position sensor'],
  [/\bcapteur\s+position\s+si[èe]ge\s+passager\b/gi, 'Passenger seat position sensor'],
  [/\bdriver\s+position\s+si[èe]ge\b/gi, 'Driver seat position sensor'],
  [/\bcapteur\s+d[ée]roulement\s+sangle\s+arri[èe]re\s+c[ôo]t[ée]\s+conducteur\b/gi, 'Rear driver side belt webbing payout sensor'],
  [/\bcapteur\s+d[ée]roulement\s+sangle\s+arri[èe]re\s+c[ôo]t[ée]\s+passager\b/gi, 'Rear passenger side belt webbing payout sensor'],
  [/\bcapteur\s+isofix\s+a\s+si[èe]ge\s+avant\s+passager\s+ou\s+cl[ée]\b/gi, 'Front passenger seat ISOFIX A sensor or inhibition switch'],
  [/\bairbag\s+frontal\s+conducteur\s+ou\s+adaptatif\s+niveau\s+1\b/gi, 'Driver frontal airbag or adaptive stage 1'],
  [/\bairbag\s+frontal\s+conducteur\s+adaptatif\s+niveau\s+2\b/gi, 'Driver frontal airbag adaptive stage 2'],
  [/\bairbag\s+frontal\s+passager\s+ou\s+adaptatif\s+niveau\s+1\b/gi, 'Passenger frontal airbag or adaptive stage 1'],
  [/\bairbag\s+frontal\s+passager\s+adaptatif\s+niveau\s+2\b/gi, 'Passenger frontal airbag adaptive stage 2'],
  [/\bairbag\s+frontal\s+genou\s+conducteur\b/gi, 'Driver knee frontal airbag'],
  [/\bairbag\s+frontal\s+conducteur\b/gi, 'Driver frontal airbag'],
  [/\bairbag\s+frontal\s+passager\b/gi, 'Passenger frontal airbag'],
  [/\bairbag\s+lat[ée]ral\s+rideau\s+t[êe]te\s+conducteur\b/gi, 'Driver side head curtain airbag'],
  [/\bairbag\s+lat[ée]ral\s+rideau\s+t[êe]te\s+passager\b/gi, 'Passenger side head curtain airbag'],
  [/\bairbag\s+lat[ée]ral\s+rideau\s+conducteur\b/gi, 'Driver side curtain airbag'],
  [/\bairbag\s+lat[ée]ral\s+rideau\s+passager\b/gi, 'Passenger side curtain airbag'],
  [/\bairbag\s+lat[ée]ral\s+rideau\s+droit\b/gi, 'Right side curtain airbag'],
  [/\bairbag\s+lat[ée]ral\s+rideau\s+gauche\b/gi, 'Left side curtain airbag'],
  [/\bairbag\s+lat[ée]ral\s+thorax\s+arri[èe]re\s+c[ôo]t[ée]\s+conducteur\b/gi, 'Rear driver side thorax airbag'],
  [/\bairbag\s+lat[ée]ral\s+thorax\s+arri[èe]re\s+c[ôo]t[ée]\s+passager\b/gi, 'Rear passenger side thorax airbag'],
  [/\bairbag\s+lat[ée]ral\s+thorax\s+avant\s+conducteur\b/gi, 'Front driver side thorax airbag'],
  [/\bairbag\s+lat[ée]ral\s+thorax\s+avant\s+passager\b/gi, 'Front passenger side thorax airbag'],
  [/\bairbag\s+lat[ée]ral\s+thorax\s+conducteur\b/gi, 'Driver side thorax airbag'],
  [/\bairbag\s+lat[ée]ral\s+thorax\s+passager\b/gi, 'Passenger side thorax airbag'],
  [/\bairbag\s+rideau\s+arri[èe]re\s+c[ôo]t[ée]\s+conducteur\b/gi, 'Rear driver side curtain airbag'],
  [/\bairbag\s+rideau\s+arri[èe]re\s+c[ôo]t[ée]\s+passager\b/gi, 'Rear passenger side curtain airbag'],
  [/\bairbag\s+rideau\s+arri[èe]re\s+c[ôo]t[ée]\s+droit\b/gi, 'Rear right curtain airbag'],
  [/\bairbag\s+rideau\s+arri[èe]re\s+c[ôo]t[ée]\s+gauche\b/gi, 'Rear left curtain airbag'],
  [/\bairbag\s+conducteur\b/gi, 'Driver airbag'],
  [/\bairbag\s+passager\b/gi, 'Passenger airbag'],
  [/\bpr[ée]tentionneur\s+2[èe]?me\s+rang[ée]e\s+conducteur\b/gi, '2nd row driver pretensioner'],
  [/\bpr[ée]tentionneur\s+2[èe]?me\s+rang[ée]e\s+passager\b/gi, '2nd row passenger pretensioner'],
  [/\bpr[ée]tentionneur\s+3[èe]?me\s+rang[ée]e\s+conducteur\b/gi, '3rd row driver pretensioner'],
  [/\bpr[ée]tentionneur\s+3[èe]?me\s+rang[ée]e\s+passager\b/gi, '3rd row passenger pretensioner'],
  [/\bpr[ée]tentionneur\s+conducteur\b/gi, 'Driver pretensioner'],
  [/\bpr[ée]tentionneur\s+passager\b/gi, 'Passenger pretensioner'],
  [/\benrouleur\s+pyro\s+central\s+arri[èe]re\s+2e\s+rang[ée]e\b/gi, 'Rear 2nd row center pyrotechnic retractor'],
  [/\benrouleur\s+pyro\s+arri[èe]re\s+c[ôo]t[ée]\s+conducteur\b/gi, 'Rear driver side pyrotechnic retractor'],
  [/\benrouleur\s+pyro\s+arri[èe]re\s+c[ôo]t[ée]\s+passager\b/gi, 'Rear passenger side pyrotechnic retractor'],
  [/\b2\s+enrouleurs\s+pyrotechniques\s+arri[èe]re\s+2e\s+rang[ée]e\s+en\s+s[ée]rie\b/gi, '2 rear 2nd row pyrotechnic retractors in series'],
  [/\b2\s+enrouleurs\s+pyrotechniques\s+avant\s+en\s+s[ée]rie\b/gi, '2 front pyrotechnic retractors in series'],
  [/\b2\s+ppbs\s+avant\s+en\s+s[ée]rie\b/gi, '2 front buckle pretensioners in series'],
  [/\b2\s+ppvs\s+avant\s+en\s+s[ée]rie\b/gi, '2 front lap pretensioners in series'],
  [/\bppboucle\s+avant\s+conducteur\b/gi, 'Front driver buckle pretensioner'],
  [/\bppboucle\s+avant\s+passager\b/gi, 'Front passenger buckle pretensioner'],
  [/\bppventral\s+avant\s+conducteur\b/gi, 'Front driver lap pretensioner'],
  [/\bppventral\s+avant\s+passager\b/gi, 'Front passenger lap pretensioner'],
  [/\br[ée]tracteur\s+pyro\s+avant\s+c[ôo]t[ée]\s+conducteur\b/gi, 'Front driver side pyrotechnic retractor'],
  [/\br[ée]tracteur\s+pyro\s+avant\s+c[ôo]t[ée]\s+passager\b/gi, 'Front passenger side pyrotechnic retractor'],
  [/\bsatellite\s+d[ée]tection\s+choc\s+lat[ée]ral\b/gi, 'Side impact detection satellite sensor'],
  [/\bsatellite\s+frontal\s+ou\s+frontal\s+c[ôo]t[ée]\s+conducteur\b/gi, 'Front or driver side front impact satellite sensor'],
  [/\bsatellite\s+lat[ée]ral\s+avant\s+conducteur\b/gi, 'Front driver side impact satellite sensor'],
  [/\bsatellite\s+lat[ée]ral\s+avant\s+passager\b/gi, 'Front passenger side impact satellite sensor'],
  [/\bsatellite\s+conducteur\b/gi, 'Driver impact satellite sensor'],
  [/\bsatellite\s+passager\b/gi, 'Passenger impact satellite sensor'],
  [/\bsatellite\s+droit\b/gi, 'Right impact satellite sensor'],
  [/\bsatellite\s+gauche\b/gi, 'Left impact satellite sensor'],
  [/\bcommande\s+t[ée]moin\s+airbag\s+on\b/gi, 'Airbag ON warning lamp control'],
  [/\bcommande\s+t[ée]moin\s+airbag\s*off\b/gi, 'Airbag OFF warning lamp control'],
  [/\bcommande\s+t[ée]moin\s+ceinture\b/gi, 'Seatbelt warning lamp control'],
  [/\bt[ée]moin\s+d[ée]faut\s+airbag\b/gi, 'Airbag fault warning lamp'],
  [/\bvoyant\s+d[ée]faut\s+airbag\s+par\s+tdb\s+via\s+can\b/gi, 'Airbag fault warning lamp via cluster CAN'],
  [/\bvoyant\s+airbag_off\s+par\s+tdb\s+via\s+can\b/gi, 'Airbag OFF warning lamp via cluster CAN'],
  [/\bvoyant\s+d[ée]faut\s+airbag\b/gi, 'Airbag fault warning lamp'],
  [/\bvoyant\s+airbag\s+off\b/gi, 'Airbag OFF warning lamp'],
  [/\berreur\s+voyant\s+d[ée]faut\b/gi, 'Fault warning lamp error'],
  [/\berreur\s+voyant\s+inhibition\b/gi, 'Inhibition warning lamp error'],

  // Electrical / Failure Types (FTB)
  [/\bcourt[-\s]?circuit\s+(?:au|a|à)\s*(?:\+?\s*12\s*v|batterie|\+\s*batt(?:erie)?|\+\s*apc|\+\s*apr[èe]s\s+contact)\s+(?:ou\s+circuit\s+ouvert|ou\s+ouvert)\b/gi, 'circuit short to battery or open'],
  [/\bcourt[-\s]?circuit\s+(?:au|a|à)\s*(?:\+?\s*12\s*v|batterie|\+\s*batt(?:erie)?|\+\s*apc|\+\s*apr[èe]s\s+contact)\b/gi, 'circuit short to battery'],
  [/\bcourt[-\s]?circuit\s+(?:[àa]\s+la\s+|a\s+la\s+|au\s+)?masse\s+(?:ou\s+circuit\s+ouvert|ou\s+ouvert)\b/gi, 'circuit short to ground or open'],
  [/\bcourt[-\s]?circuit\s+(?:[àa]\s+la\s+|a\s+la\s+|au\s+)?masse\b/gi, 'circuit short to ground'],
  [/\bcircuit\s+ouvert\s+ou\s+court[-\s]?circuit\s+(?:[àa]\s+la\s+)?masse\b/gi, 'circuit short to ground or open'],
  [/\bcircuit\s+ouvert\s+ou\s+court[-\s]?circuit\s+(?:au|a|à)\s*(?:\+?12v|batterie|\+)\b/gi, 'circuit short to battery or open'],
  [/\bcourt[-\s]?circuit\s+entre\s+fils\b/gi, 'short circuit between wires'],
  [/\bcircuit\s+ouvert\b/gi, 'circuit open'],
  [/\bcourt[-\s]?circuit\b/gi, 'short circuit'],
  [/\btension\s+trop\s+(?:haute|[ée]lev[ée]e)\b/gi, 'voltage too high'],
  [/\btension\s+trop\s+(?:basse|faible)\b/gi, 'voltage too low'],
  [/\btension\s+hors\s+(?:plage|tol[ée]rance)\b/gi, 'voltage out of range'],
  [/\bcourant\s+trop\s+(?:haut|[ée]lev[ée])\b/gi, 'current too high'],
  [/\bcourant\s+trop\s+(?:bas|faible)\b/gi, 'current too low'],
  [/\br[ée]sistance\s+trop\s+(?:haute|[ée]lev[ée]e)\b/gi, 'resistance too high'],
  [/\br[ée]sistance\s+trop\s+(?:basse|faible)\b/gi, 'resistance too low'],
  [/\bsignal\s+hors\s+plage\b/gi, 'signal out of range'],
  [/\bsignal\s+incoh[ée]rent\b/gi, 'incoherent signal'],
  [/\bincoh[ée]rence\s+signal\b/gi, 'signal incoherence'],
  [/\bsignal\s+absent\b/gi, 'missing signal'],
  [/\bsignal\s+invalide\b/gi, 'invalid signal'],
  [/\bsignal\s+trop\s+(?:haut|[ée]lev[ée])\b/gi, 'signal too high'],
  [/\bsignal\s+trop\s+(?:bas|faible)\b/gi, 'signal too low'],
  [/\bseuil\s+maxi(?:mum)?\s+d[ée]pass[ée]\b/gi, 'maximum threshold exceeded'],
  [/\bseuil\s+mini(?:mum)?\s+d[ée]pass[ée]\b/gi, 'below minimum threshold'],
  [/\bau[-\s]?dessus\s+du\s+seuil\b/gi, 'above threshold'],
  [/\ben[-\s]?dessous\s+du\s+seuil\b/gi, 'below threshold'],
  [/\bhors\s+plage\b/gi, 'out of range'],
  [/\bsurtension\b/gi, 'overvoltage'],
  [/\bsous[-\s]?tension\b/gi, 'undervoltage'],
  [/\bsurchauffe\b/gi, 'overheating'],
  [/\bsurintensit[ée]\b/gi, 'overcurrent'],
  [/\bcapacit[ée]\s+non\s+charg[ée]e\b/gi, 'Backup capacitor not charged'],
  [/\beeprom\s+non\s+programm[ée]e\b/gi, 'EEPROM not programmed'],
  [/\beeprom\s+hs\b/gi, 'Faulty EEPROM'],
  [/\berreur\s+acc[èe]s\s+eeprom\b/gi, 'EEPROM access error'],
  [/\berreur\s+interne\s+bus\s+transmission\b/gi, 'Internal transmission bus error'],
  [/\berreur\s+d[ée]faut\b/gi, 'Fault error'],

  // ABS / Brakes / Steering / Chassis
  [/\bg[ée]n[ée]rique\s+capteur\s+vitesse\s+roue\b/gi, 'Generic wheel speed sensor'],
  [/\bcapteur\s+vitesse\s+roue\s+avd\b/gi, 'Front right wheel speed sensor'],
  [/\bcapteur\s+vitesse\s+roue\s+avg\b/gi, 'Front left wheel speed sensor'],
  [/\bcapteur\s+vitesse\s+roue\s+ard\b/gi, 'Rear right wheel speed sensor'],
  [/\bcapteur\s+vitesse\s+roue\s+arg\b/gi, 'Rear left wheel speed sensor'],
  [/\bcapteur\s+vitesse\s+roue\b/gi, 'Wheel speed sensor'],
  [/\bcapteur\s+p[ée]dale\s+de\s+frein\b/gi, 'Brake pedal sensor'],
  [/\bcontacteur\s+(?:de\s+)?p[ée]dale\s+de\s+frein\b/gi, 'Brake pedal switch'],
  [/\bcontacteur\s+(?:de\s+)?p[ée]dale\s+d['’]embrayage\b/gi, 'Clutch pedal switch'],
  [/\bentr[ée]e\s+frein\s+[àa]\s+main\b/gi, 'Parking brake input'],
  [/\bniveau\s+liquide\s+de\s+frein\b/gi, 'Brake fluid level'],
  [/\bsortie\s+t[ée]moin\s+usure\s+plaquette\b/gi, 'Brake pad wear warning lamp output'],
  [/\bdirection\s+assist[ée]e\s+[ée]lectrique\b/gi, 'Electric power steering'],
  [/\bdirection\s+assist[ée]e\b/gi, 'Power steering'],
  [/\bcapteur\s+(?:d['’])?angle\s+(?:de\s+)?volant\b/gi, 'Steering wheel angle sensor'],
  [/\bcapteur\s+(?:de\s+)?couple\s+(?:de\s+)?direction\b/gi, 'Steering torque sensor'],

  // Cluster / UCH / Body / Network
  [/\bcapteur\s+jauge\s+carburant\b/gi, 'Fuel level gauge sensor'],
  [/\bcapteur\s+niveau\s+huile\b/gi, 'Oil level sensor'],
  [/\bcapteur\s+temp[ée]rature\s+ext[ée]rieure\b/gi, 'Outside air temperature sensor'],
  [/\bpilotage\s+temp[ée]rature\s+ext[ée]rieure\b/gi, 'Outside air temperature control'],
  [/\bliaison\s+filaire\s+temp[ée]rature\s+ext\.?\b/gi, 'Outside temperature wired link'],
  [/\bcapteur\s+de\s+pluie\b/gi, 'Rain sensor'],
  [/\bcapteur\s+de\s+lumi[èe]re\b/gi, 'Light sensor'],
  [/\bbague\s+anti[-\s]?d[ée]marrage\b/gi, 'Immobilizer transponder ring'],
  [/\bliaison\s+avec\s+bague\s+transpondeur\b/gi, 'Transponder ring link'],
  [/\bcommande\s+sous\s+volant\b/gi, 'Steering column stalk switch'],
  [/\bmanette\s+sous\s+volant\b/gi, 'Steering column stalk switch'],
  [/\bsortie\s+clignotant\s+gauche\b/gi, 'Left turn signal output'],
  [/\bsortie\s+clignotant\s+droit\b/gi, 'Right turn signal output'],
  [/\bsortie\s+pilotage\s+descente\s+l[èe]ve\s+vitre\b/gi, 'Window down control output'],
  [/\bsortie\s+pilotage\s+mont[ée]e\s+l[èe]ve\s+vitre\b/gi, 'Window up control output'],
  [/\bsortie\s+autorisation\s+vitres\s+[ée]lec\.?\b/gi, 'Power windows enable output'],
  [/\bsortie\s+pilotage\s+led\s+clim\b/gi, 'A/C LED control output'],
  [/\bsortie\s+pilotage\s+led\s+verlog\b/gi, 'Immobilizer LED control output'],
  [/\bsortie\s+de\s+pilotage\s+moteur\s+coffre\b/gi, 'Trunk lock motor control output'],
  [/\bsortie\s+relais\s+ptc\b/gi, 'PTC heater relay output'],
  [/\bled\s+lunette\s+arri[èe]re\s+chauffante\b/gi, 'Rear window defroster LED'],
  [/\blunette\s+arri[èe]re\s+chauffante\b/gi, 'Rear window defroster'],
  [/\bessui[e]?[-\s]?vitre\s+arri[èe]re\b/gi, 'Rear windshield wiper'],
  [/\bessuyage\s+arri[èe]re\b/gi, 'Rear wiper'],
  [/\bserrure\s+coffre\b/gi, 'Trunk lock actuator'],
  [/\bserrure\s+conducteur\b/gi, 'Driver door lock actuator'],
  [/\bserrure\s+passager\b/gi, 'Passenger door lock actuator'],
  [/\bserrures\s+arri[èe]res\b/gi, 'Rear door lock actuators'],
  [/\bfonction\s+child\s+lock\s+d[ée]fectueuse\b/gi, 'Child lock function faulty'],
  [/\bd[ée]faut\s+m[ée]moire\s+bcm\b/gi, 'BCM memory fault'],
  [/\bm[ée]moire\s+bcm\b/gi, 'BCM memory'],
  [/\bpressions\s+pr[ée]conis[ée]es\b/gi, 'Recommended tire pressures'],
  [/\bvitesse\s+non\s+re[çc]ue\s+de\s+l['’ ]?abs\b/gi, 'Vehicle speed not received from ABS'],
  [/\bsurveillance\s+param[èe]tre\s+can\s+vitesse\s+invalide\b/gi, 'Invalid CAN speed parameter monitoring'],
  [/\bparam[èe]tre\s+can\s+produit\s+vitesse\s+affich[ée]e\b/gi, 'CAN displayed speed parameter'],
  [/\bperte\s+trame\s+cam[ée]ra\b/gi, 'Camera CAN frame lost'],
  [/\bperte\s+(?:de\s+)?trame\b/gi, 'CAN frame lost'],
  [/\bcan\s+v[ée]hicule\b/gi, 'Vehicle CAN bus'],
  [/\br[ée]seau\s+can\b/gi, 'CAN network'],
  [/\btension\s+batterie\b/gi, 'Battery voltage'],
  [/\balimentation\s+du\s+calculateur\b/gi, 'Control unit power supply'],
  [/\balimentation\s+calculateur\b/gi, 'Control unit power supply'],
  [/\balimentation\s+capteur\b/gi, 'Sensor power supply'],
  [/\btension\s+capteur\b/gi, 'Sensor supply voltage'],

  // Powertrain / Diesel / Injection / DPF / EGR / Turbo
  [/\bfiltre\s+[àa]\s+particules\b/gi, 'Diesel particulate filter (DPF)'],
  [/\bvanne\s+egr\b/gi, 'EGR valve'],
  [/\bbougies?\s+de\s+pr[ée]chauffage\b/gi, 'Glow plugs'],
  [/\bbo[îi]tier\s+de\s+pr[ée]chauffage\b/gi, 'Glow plug control module'],
  [/\bcapteur\s+(?:de\s+)?pression\s+(?:de\s+)?rail\b/gi, 'Fuel rail pressure sensor'],
  [/\bcapteur\s+(?:de\s+)?pression\s+(?:de\s+)?suralimentation\b/gi, 'Boost pressure sensor'],
  [/\bcapteur\s+(?:de\s+)?pression\s+diff[ée]rentielle\b/gi, 'Differential pressure sensor'],
  [/\bcapteur\s+(?:de\s+)?pression\s+(?:d['’])?huile\b/gi, 'Oil pressure sensor'],
  [/\bcapteur\s+(?:de\s+)?pression\s+atmosph[ée]rique\b/gi, 'Barometric pressure sensor'],
  [/\bcapteur\s+(?:de\s+)?temp[ée]rature\s+(?:d['’])?eau\b/gi, 'Engine coolant temperature sensor'],
  [/\bcapteur\s+(?:de\s+)?temp[ée]rature\s+(?:de\s+)?liquide\s+de\s+refroidissement\b/gi, 'Engine coolant temperature sensor'],
  [/\bcapteur\s+(?:de\s+)?temp[ée]rature\s+(?:d['’])?air\s+(?:d['’])?admission\b/gi, 'Intake air temperature sensor'],
  [/\bcapteur\s+(?:de\s+)?temp[ée]rature\s+(?:de\s+)?carburant\b/gi, 'Fuel temperature sensor'],
  [/\bcapteur\s+(?:de\s+)?temp[ée]rature\s+(?:d['’])?huile\b/gi, 'Engine oil temperature sensor'],
  [/\bcapteur\s+(?:de\s+)?temp[ée]rature\s+(?:des\s+)?gaz\s+d['’][ée]chappement\b/gi, 'Exhaust gas temperature sensor'],
  [/\bcapteur\s+arbre\s+[àa]\s+cames\b/gi, 'Camshaft position sensor'],
  [/\bcapteur\s+(?:de\s+)?vilebrequin\b/gi, 'Crankshaft position sensor'],
  [/\bcapteur\s+(?:de\s+)?r[ée]gime\s+moteur\b/gi, 'Engine speed sensor'],
  [/\bcapteur\s+p[ée]dale\s+d['’]acc[ée]l[ée]rateur\b/gi, 'Accelerator pedal position sensor'],
  [/\bd[ée]bitm[èe]tre\s+d['’]air\b/gi, 'Mass air flow (MAF) sensor'],
  [/\bsonde\s+(?:[àa]\s+)?oxyg[èe]ne\b/gi, 'Oxygen (O2) sensor'],
  [/\bsonde\s+lambda\b/gi, 'Lambda (O2) sensor'],
  [/\b[ée]lectrovanne\s+(?:de\s+)?suralimentation\b/gi, 'Turbocharger boost solenoid valve'],
  [/\bbo[îi]tier\s+papillon\b/gi, 'Throttle body'],
  [/\bpompe\s+[àa]\s+carburant\b/gi, 'Fuel pump'],
  [/\bpompe\s+haute\s+pression\b/gi, 'High pressure fuel pump'],
  [/\binjecteur\s+cylindre\s+(\d)\b/gi, 'Cylinder $1 fuel injector'],
  [/\bbobine\s+d['’]allumage\b/gi, 'Ignition coil'],
  [/\bverrou\s+(?:de\s+)?colonne\b/gi, 'Steering column lock'],
  [/\bantid[ée]marrage\b/gi, 'Immobilizer'],
];

/** Single-word French automotive vocabulary fallback (applied only if string is detected as French) */
const WORD_RULES: Array<[RegExp, string]> = [
  [/\bcalculateur\b/gi, 'Control unit'],
  [/\bbo[îi]tier\b/gi, 'Module'],
  [/\bcapteur\b/gi, 'Sensor'],
  [/\bactionneur\b/gi, 'Actuator'],
  [/\bcontacteur\b/gi, 'Switch'],
  [/\bcommutateur\b/gi, 'Switch'],
  [/\binterrupteur\b/gi, 'Switch'],
  [/\b[ée]lectrovanne\b/gi, 'Solenoid valve'],
  [/\bvanne\b/gi, 'Valve'],
  [/\bpompe\b/gi, 'Pump'],
  [/\brelais\b/gi, 'Relay'],
  [/\bfaisceau\b/gi, 'Wiring harness'],
  [/\balimentation\b/gi, 'Power supply'],
  [/\bbatterie\b/gi, 'Battery'],
  [/\btension\b/gi, 'Voltage'],
  [/\bcourant\b/gi, 'Current'],
  [/\br[ée]sistance\b/gi, 'Resistance'],
  [/\bfr[ée]quence\b/gi, 'Frequency'],
  [/\bpression\b/gi, 'Pressure'],
  [/\btemp[ée]rature\b/gi, 'Temperature'],
  [/\bd[ée]bit\b/gi, 'Flow'],
  [/\bniveau\b/gi, 'Level'],
  [/\bvitesse\b/gi, 'Speed'],
  [/\br[ée]gime\b/gi, 'Speed (RPM)'],
  [/\bcouple\b/gi, 'Torque'],
  [/\bhuile\b/gi, 'Oil'],
  [/\bcarburant\b/gi, 'Fuel'],
  [/\beau\b/gi, 'Coolant'],
  [/\bliquide\b/gi, 'Fluid'],
  [/\bfrein\b/gi, 'Brake'],
  [/\bembrayage\b/gi, 'Clutch'],
  [/\bp[ée]dale\b/gi, 'Pedal'],
  [/\broue\b/gi, 'Wheel'],
  [/\bvolant\b/gi, 'Steering wheel'],
  [/\bdirection\b/gi, 'Steering'],
  [/\bmoteur\b/gi, 'Engine'],
  [/\bsuralimentation\b/gi, 'Boost'],
  [/\b[ée]chappement\b/gi, 'Exhaust'],
  [/\badmission\b/gi, 'Intake'],
  [/\bpapillon\b/gi, 'Throttle'],
  [/\binjecteur\b/gi, 'Injector'],
  [/\ballumage\b/gi, 'Ignition'],
  [/\bbougie\b/gi, 'Plug'],
  [/\bpr[ée]chauffage\b/gi, 'Preheating'],
  [/\bpr[ée]tentionneur\b/gi, 'Pretensioner'],
  [/\benrouleur\b/gi, 'Retractor'],
  [/\bceinture\b/gi, 'Seatbelt'],
  [/\bsi[èe]ge\b/gi, 'Seat'],
  [/\bconducteur\b/gi, 'Driver'],
  [/\bpassager\b/gi, 'Passenger'],
  [/\bporte\b/gi, 'Door'],
  [/\bcoffre\b/gi, 'Trunk'],
  [/\bcapot\b/gi, 'Hood'],
  [/\bvitre\b/gi, 'Window'],
  [/\bserrure\b/gi, 'Lock'],
  [/\bverrouillage\b/gi, 'Locking'],
  [/\bd[ée]verrouillage\b/gi, 'Unlocking'],
  [/\bclignotant\b/gi, 'Turn signal'],
  [/\bfeux?\b/gi, 'Light'],
  [/\bvoyant\b/gi, 'Warning lamp'],
  [/\bt[ée]moin\b/gi, 'Warning lamp'],
  [/\bclimatisation\b/gi, 'A/C'],
  [/\bchauffage\b/gi, 'Heater'],
  [/\bd[ée]givrage\b/gi, 'Defroster'],
  [/\bventilateur\b/gi, 'Fan'],
  [/\bcompresseur\b/gi, 'Compressor'],
  [/\balternateur\b/gi, 'Alternator'],
  [/\bd[ée]marreur\b/gi, 'Starter'],
  [/\bcl[ée]\b/gi, 'Key'],
  [/\bcarte\b/gi, 'Card'],
  [/\bantenne\b/gi, 'Antenna'],
  [/\btranspondeur\b/gi, 'Transponder'],
  [/\bm[ée]moire\b/gi, 'Memory'],
  [/\br[ée]seau\b/gi, 'Network'],
  [/\btrame\b/gi, 'Frame'],
  [/\bligne\b/gi, 'Line'],
  [/\bentr[ée]e\b/gi, 'Input'],
  [/\bsortie\b/gi, 'Output'],
  [/\bcommande\b/gi, 'Control'],
  [/\bpilotage\b/gi, 'Control'],
  [/\bsurveillance\b/gi, 'Monitoring'],
  [/\bparam[èe]tre\b/gi, 'Parameter'],
  [/\bapprentissage\b/gi, 'Learning'],
  [/\bt[ée]l[ée]codage\b/gi, 'Coding'],
  [/\bv[ée]hicule\b/gi, 'Vehicle'],
  [/\bcam[ée]ra\b/gi, 'Camera'],
  [/\bjauge\b/gi, 'Gauge'],
  [/\bfiltre\b/gi, 'Filter'],
  [/\bsonde\b/gi, 'Sensor'],
  [/\bavant\b/gi, 'Front'],
  [/\barri[èe]re\b/gi, 'Rear'],
  [/\bgauche\b/gi, 'Left'],
  [/\bdroite?\b/gi, 'Right'],
  [/\bc[ôo]t[ée]\b/gi, 'Side'],
  [/\bext[ée]rieure?\b/gi, 'Outer'],
  [/\bint[ée]rieure?\b/gi, 'Inner'],
  [/\binterne\b/gi, 'Internal'],
  [/\bexterne\b/gi, 'External'],
  [/\b2[èe]?me\s+rang[ée]e\b/gi, '2nd row'],
  [/\b3[èe]?me\s+rang[ée]e\b/gi, '3rd row'],
  [/\bavd\b/gi, 'FR'],
  [/\bavg\b/gi, 'FL'],
  [/\bard\b/gi, 'RR'],
  [/\barg\b/gi, 'RL'],
  [/\bd[ée]faut\b/gi, 'Fault'],
  [/\berreur\b/gi, 'Error'],
  [/\bpanne\b/gi, 'Failure'],
  [/\bd[ée]fectueu(?:x|se)\b/gi, 'Faulty'],
  [/\bincoh[ée]ren(?:t|te|ce)\b/gi, 'Incoherent'],
  [/\binvalide\b/gi, 'Invalid'],
  [/\babsent[e]?\b/gi, 'Missing'],
  [/\bmuet\b/gi, 'Silent'],
  [/\bmanquant[e]?\b/gi, 'Missing'],
  [/\bouvert[e]?\b/gi, 'Open'],
  [/\bferm[ée]e?\b/gi, 'Closed'],
  [/\bbloqu[ée]e?\b/gi, 'Stuck'],
  [/\bverrouill[ée]e?\b/gi, 'Locked'],
  [/\bnon\s+programm[ée]e?\b/gi, 'Not programmed'],
  [/\bnon\s+configur[ée]e?\b/gi, 'Not configured'],
  [/\bnon\s+appris[e]?\b/gi, 'Not learned'],
  [/\bnon\s+re[çc]ue?\b/gi, 'Not received'],
  [/\b[ée]tat\b/gi, 'State'],
  [/\bg[ée]n[ée]ral\b/gi, 'General'],
  [/\bpar\b/gi, 'by'],
  [/\bavec\b/gi, 'with'],
  [/\bsans\b/gi, 'without'],
  [/\bou\b/gi, 'or'],
  [/\bet\b/gi, 'and'],
  [/\bdu\b/gi, 'of'],
  [/\bdes\b/gi, 'of'],
  [/\bde\b/gi, 'of'],
  [/\bd['’]/gi, ''],
  [/\b[àa]\b/gi, 'to'],
  [/\bau\b/gi, 'to'],
  [/\ben\s+s[ée]rie\b/gi, 'in series'],
];

/** Strong French signal regex (avoids touching pure English descriptions) */
const FRENCH_DETECTOR_RE =
  /[éèêëàâçôùûîïÉÈÊÀÇ]|(?:\b(?:capteur|calculateur|d[ée]faut|court[-\s]?circuit|masse|ouvert|pr[ée]tentionneur|enrouleur|vanne|bougie|pression|alimentation|batterie|vitesse|roue|frein|si[èe]ge|ceinture|cl[ée]|verrou|colonne|moteur|r[ée]seau|v[ée]hicule|feux|clignotant|essuie|essuyage|voyant|t[ée]moin|relais|suralimentation|[ée]chappement|d[ée]bitm[èe]tre|sonde|commande|pilotage|[ée]lectrovanne|filtre|particules|carburant|embrayage|p[ée]dale|bo[îi]tier|faisceau|injecteur|allumage|bobine|antid[ée]marrage|incoh[ée]ren\w*|avant|arri[èe]re|gauche|droite?|conducteur|passager|porte|vitre|serrure|climatisation|chauffage|d[ée]givrage|jauge|niveau|huile|liquide|pompe|papillon|contacteur|commutateur|interrupteur|actionneur|ventilateur|compresseur|alternateur|d[ée]marreur|direction|volant|coffre|bague|transpondeur|m[ée]moire|hors\s+plage|seuil|surtension|sous[-\s]?tension|trame|perte|entr[ée]e|sortie|surveillance|param[èe]tre|apprentissage|t[ée]l[ée]codage|interne|externe|panne|erreur|capacit[ée]|c[ôo]t[ée]|rang[ée]e|lumi[èe]re|pluie|lunette|manette|liaison|filaire|pr[ée]conis[ée]es|verrouill[ée]e?|programm[ée]e?|configur[ée]e?)\b)/i;

/** Returns true when a DTC/FTB text contains French words or diacritics */
export function isFrenchAutomotiveText(text: string): boolean {
  const fixed = fixFrenchMojibake(text.trim());
  if (!fixed) return false;
  return FRENCH_DETECTOR_RE.test(fixed);
}

function translateFrenchSegment(segment: string): string {
  let out = fixFrenchMojibake(segment.trim());
  if (!out || !isFrenchAutomotiveText(out)) {
    return out;
  }

  for (const [pattern, replacement] of PHRASE_RULES) {
    out = out.replace(pattern, replacement as string);
  }

  // If French markers remain after phrase substitution, apply automotive word-level glossary
  if (isFrenchAutomotiveText(out)) {
    for (const [pattern, replacement] of WORD_RULES) {
      out = out.replace(pattern, replacement);
    }
  }

  // Normalize whitespace & stray punctuation left by French articles/prepositions
  out = out
    .replace(/\s{2,}/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();

  // Preserve sentence-case readability if original started uppercase
  if (out.length > 1 && /^[a-z]/.test(out) && /^[A-ZÉÈÊÀÇ]/.test(segment.trim())) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }

  return out;
}

/**
 * Translates a Renault DDT2000 DTC device or failure-type description from French to English.
 * - Pure English descriptions are returned verbatim.
 * - Bilingual DDT2000 strings like "APPRENTISSAGE (MANUAL LEARNING)" or
 *   "Capteur Exterieur Gauche_Rear_Left_End_Sensor" extract or translate cleanly to English.
 */
export function translateDtcDescriptionToEnglish(rawText: string): string {
  const fixed = fixFrenchMojibake(rawText).trim();
  if (!fixed) return fixed;

  // Fast path: already pure English
  if (!isFrenchAutomotiveText(fixed)) {
    return fixed;
  }

  // Pattern 1: "French_Prefix_English_Suffix" used in Renault Park Assist XMLs
  // e.g. "Capteur Exterieur Gauche_Rear_Left_End_Sensor" -> "Rear Left End Sensor"
  const underscoreEnMatch = fixed.match(
    /_((?:Rear|Front|Left|Right|Sensor|Control|Power|Supply|Module|Switch|Lamp|Valve)[A-Za-z0-9_]+)$/
  );
  if (underscoreEnMatch && !isFrenchAutomotiveText(underscoreEnMatch[1].replace(/_/g, ' '))) {
    return underscoreEnMatch[1].replace(/_/g, ' ').trim();
  }

  // Pattern 2: "FRENCH TEXT (English translation)" where parenthetical is already clean English
  const parenMatch = fixed.match(/^([^(]+?)\s*\(([^)]+)\)(.*)$/);
  if (parenMatch) {
    const before = parenMatch[1].trim();
    const inside = parenMatch[2].trim();
    const after = parenMatch[3].trim();

    // Case 2a: French outside + English inside (e.g. "Sortie pilotage descente lève vitre (Window control down output)")
    if (isFrenchAutomotiveText(before) && !isFrenchAutomotiveText(inside) && inside.length >= 4) {
      const cleanedInside =
        inside === inside.toUpperCase() && inside.length > 4
          ? inside.charAt(0) + inside.slice(1).toLowerCase()
          : inside;
      return after ? `${cleanedInside} ${translateFrenchSegment(after)}`.trim() : cleanedInside;
    }

    // Case 2b: English code/label outside + French inside (e.g. "DI_LEFT_SIDE (Sortie Clignotant gauche)")
    if (!isFrenchAutomotiveText(before) && isFrenchAutomotiveText(inside)) {
      const translatedInside = translateFrenchSegment(inside);
      const tail = after ? ` ${translateFrenchSegment(after)}` : '';
      return `${before} (${translatedInside})${tail}`.trim();
    }
  }

  // Pattern 3: Bilingual slash format (e.g. "COMBI_SW_FAILURE/ manette sous volant" or "CAN_NETWORK Faillure / Reseau CAN")
  if (fixed.includes('/')) {
    const parts = fixed.split('/').map((p) => p.trim()).filter(Boolean);
    const translatedParts = parts.map((p) =>
      isFrenchAutomotiveText(p) ? translateFrenchSegment(p) : p.replace(/\bFaillure\b/gi, 'Failure')
    );
    return translatedParts.join(' / ');
  }

  return translateFrenchSegment(fixed);
}
