// Builds a genuine, valid multi-page binary PDF 1.4 Question Bank file in-memory
// with 3 sections, numbered questions, two-column Answer Key tables, and detailed prose Explanations
// (designed to test section detection, question coordinates, and the Hard Stop Rule).

interface DrawOp {
  text: string;
  x: number;
  y: number; // PDF y from bottom (0..792)
  size: number;
  bold?: boolean;
}

function escapePdfText(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function buildPageStream(ops: DrawOp[], pageNum: number, totalPages: number): string {
  const lines: string[] = [];

  // Subtle top rule & footer
  lines.push('0.82 0.82 0.82 RG 0.7 w 54 752 m 558 752 l S');
  lines.push('0.82 0.82 0.82 RG 0.7 w 54 46 m 558 46 l S');
  lines.push('0 0 0 rg');

  for (const op of ops) {
    const font = op.bold ? '/F2' : '/F1';
    lines.push(`BT ${font} ${op.size} Tf 1 0 0 1 ${op.x} ${op.y} Tm (${escapePdfText(op.text)}) Tj ET`);
  }

  lines.push(
    `BT /F1 9 Tf 1 0 0 1 54 30 Tm (Clinical Sciences Question Bank — Practice Edition) Tj ET`
  );
  lines.push(`BT /F1 9 Tf 1 0 0 1 510 30 Tm (Page ${pageNum} of ${totalPages}) Tj ET`);

  return lines.join('\n');
}

export function generateSampleQuestionBankPdf(): { fileName: string; buffer: ArrayBuffer } {
  const pages: DrawOp[][] = [];

  // Page 1: Table of Contents (demonstrates TOC title recognition & per-section Answer Key matching)
  pages.push([
    { text: 'Table of Contents', x: 54, y: 716, size: 18, bold: true },
    { text: 'Clinical Sciences Question Bank — Practice Edition', x: 54, y: 692, size: 10.5 },
    { text: 'Section 1: Cardiovascular Physiology .........................................', x: 54, y: 642, size: 11.5, bold: true },
    { text: '2', x: 536, y: 642, size: 11.5 },
    { text: 'Section 2: Pulmonary Gas Exchange & Mechanics ..............................', x: 54, y: 612, size: 11.5, bold: true },
    { text: '4', x: 536, y: 612, size: 11.5 },
    { text: 'Section 3: Renal Clearance & Acid-Base Balance .............................', x: 54, y: 582, size: 11.5, bold: true },
    { text: '6', x: 536, y: 582, size: 11.5 },
  ]);

  // Page 2: Chapter 1 Questions 1-4
  pages.push([
    { text: 'Section 1: Cardiovascular Physiology', x: 54, y: 720, size: 17, bold: true },
    { text: 'Select the single best answer for each clinical vignette below.', x: 54, y: 698, size: 10 },

    { text: '1. A 62-year-old man presents with exertional dyspnea and a harsh crescendo-', x: 54, y: 660, size: 11, bold: true },
    { text: 'decrescendo systolic murmur radiating to the carotid arteries. Which hemodynamic', x: 68, y: 644, size: 11 },
    { text: 'change is most likely present across the aortic valve?', x: 68, y: 628, size: 11 },
    { text: 'A) Decreased left ventricular end-diastolic pressure', x: 74, y: 608, size: 10.5 },
    { text: 'B) Elevated systolic pressure gradient between LV and aorta', x: 74, y: 592, size: 10.5 },
    { text: 'C) Widened pulse pressure with bounding radial pulses', x: 74, y: 576, size: 10.5 },
    { text: 'D) Premature closure of the mitral valve in diastole', x: 74, y: 560, size: 10.5 },

    { text: '2. During rapid ventricular ejection in a healthy adult at rest, which phase of', x: 54, y: 520, size: 11, bold: true },
    { text: 'the Wiggers diagram corresponds to the peak of the aortic pressure curve?', x: 68, y: 504, size: 11 },
    { text: 'A) Immediately preceding the QRS complex', x: 74, y: 484, size: 10.5 },
    { text: 'B) At the onset of the first heart sound (S1)', x: 74, y: 468, size: 10.5 },
    { text: 'C) Midway between the QRS complex and the T wave', x: 74, y: 452, size: 10.5 },
    { text: 'D) Directly after the dicrotic notch', x: 74, y: 436, size: 10.5 },

    { text: '3. Administration of a selective beta-1 adrenergic agonist primarily increases', x: 54, y: 396, size: 11, bold: true },
    { text: 'myocardial contractility through which intracellular second messenger?', x: 68, y: 380, size: 11 },
    { text: 'A) Cyclic AMP activating protein kinase A', x: 74, y: 360, size: 10.5 },
    { text: 'B) Cyclic GMP activating nitric oxide synthase', x: 74, y: 344, size: 10.5 },
    { text: 'C) Inositol trisphosphate depleting cytosolic calcium', x: 74, y: 328, size: 10.5 },
    { text: 'D) Diacylglycerol inhibiting L-type calcium channels', x: 74, y: 312, size: 10.5 },

    { text: '4. Which vascular bed exhibits the greatest proportion of total systemic', x: 54, y: 272, size: 11, bold: true },
    { text: 'vascular resistance under basal physiological conditions?', x: 68, y: 256, size: 11 },
    { text: 'A) Elastic conduit arteries', x: 74, y: 236, size: 10.5 },
    { text: 'B) Muscular arterioles', x: 74, y: 220, size: 10.5 },
    { text: 'C) Fenestrated capillaries', x: 74, y: 204, size: 10.5 },
    { text: 'D) Systemic capacitance venules', x: 74, y: 188, size: 10.5 },
  ]);

  // Page 2: Chapter 1 Questions 5-6 + Answer Key Table + Detailed Explanations (tests Hard Stop!)
  pages.push([
    { text: '5. A sudden decrease in carotid sinus baroreceptor firing rate triggers which', x: 54, y: 716, size: 11, bold: true },
    { text: 'immediate autonomic reflex response?', x: 68, y: 700, size: 11 },
    { text: 'A) Increased vagal efferent tone to the SA node', x: 74, y: 680, size: 10.5 },
    { text: 'B) Decreased sympathetic vasoconstrictor outflow', x: 74, y: 664, size: 10.5 },
    { text: 'C) Increased sympathetic outflow and heart rate', x: 74, y: 648, size: 10.5 },
    { text: 'D) Systemic arteriolar vasodilation', x: 74, y: 632, size: 10.5 },

    { text: '6. On a left ventricular pressure-volume loop, an isolated increase in afterload', x: 54, y: 594, size: 11, bold: true },
    { text: 'most directly produces which of the following changes?', x: 68, y: 578, size: 11 },
    { text: 'A) Increased stroke volume and lower end-systolic volume', x: 74, y: 558, size: 10.5 },
    { text: 'B) Increased end-systolic volume and reduced stroke volume', x: 74, y: 542, size: 10.5 },
    { text: 'C) Decreased peak systolic ventricular pressure', x: 74, y: 526, size: 10.5 },
    { text: 'D) Shift of the end-diastolic volume markedly leftward', x: 74, y: 510, size: 10.5 },

    // Strict two-column Answer Key table
    { text: 'Answer Key', x: 54, y: 458, size: 14, bold: true },
    { text: 'Q. No.', x: 64, y: 434, size: 10.5, bold: true },
    { text: 'Ans', x: 148, y: 434, size: 10.5, bold: true },
    { text: '1', x: 64, y: 414, size: 10.5 },
    { text: 'B', x: 148, y: 414, size: 10.5 },
    { text: '2', x: 64, y: 396, size: 10.5 },
    { text: 'C', x: 148, y: 396, size: 10.5 },
    { text: '3', x: 64, y: 378, size: 10.5 },
    { text: 'A', x: 148, y: 378, size: 10.5 },
    { text: '4', x: 64, y: 360, size: 10.5 },
    { text: 'B', x: 148, y: 360, size: 10.5 },
    { text: '5', x: 64, y: 342, size: 10.5 },
    { text: 'C', x: 148, y: 342, size: 10.5 },
    { text: '6', x: 64, y: 324, size: 10.5 },
    { text: 'B', x: 148, y: 324, size: 10.5 },

    // Detailed prose explanations immediately following — parser MUST STOP before here!
    { text: 'Explanations', x: 54, y: 286, size: 13, bold: true },
    { text: '1. B is correct. Calcific aortic stenosis narrows the valve orifice and creates a large', x: 54, y: 264, size: 10 },
    { text: 'systolic pressure gradient between the left ventricle and ascending aorta. Choice C describes', x: 54, y: 249, size: 10 },
    { text: 'aortic regurgitation rather than stenosis. Choice A is incorrect because concentric hypertrophy', x: 54, y: 234, size: 10 },
    { text: 'reduces compliance and elevates left ventricular end-diastolic pressure.', x: 54, y: 219, size: 10 },
    { text: '2. C is correct. Ventricular depolarization (QRS) initiates isovolumetric contraction, after which', x: 54, y: 196, size: 10 },
    { text: 'aortic pressure climbs rapidly to peak during mid-systole prior to ventricular repolarization (T).', x: 54, y: 181, size: 10 },
    { text: '3. A is correct. Beta-1 receptors couple to Gs proteins, stimulating adenylyl cyclase to raise cAMP.', x: 54, y: 158, size: 10 },
  ]);

  // Page 3: Section 2 Pulmonology Questions 1-5
  pages.push([
    { text: 'Section 2: Pulmonary Gas Exchange & Mechanics', x: 54, y: 720, size: 17, bold: true },
    { text: 'Evaluate each respiratory mechanics scenario carefully.', x: 54, y: 698, size: 10 },

    { text: 'Q1. Which lung volume remains inside the thorax at the end of a maximal', x: 54, y: 660, size: 11, bold: true },
    { text: 'forced expiration and cannot be measured by simple spirometry?', x: 68, y: 644, size: 11 },
    { text: 'A) Inspiratory reserve volume', x: 74, y: 624, size: 10.5 },
    { text: 'B) Vital capacity', x: 74, y: 608, size: 10.5 },
    { text: 'C) Expiratory reserve volume', x: 74, y: 592, size: 10.5 },
    { text: 'D) Residual volume', x: 74, y: 576, size: 10.5 },

    { text: 'Q2. At the apex of an upright lung in a resting healthy individual, the', x: 54, y: 536, size: 11, bold: true },
    { text: 'ventilation-to-perfusion (V/Q) ratio is best characterized as:', x: 68, y: 520, size: 11 },
    { text: 'A) Higher than 1.0 due to proportionally greater drop in perfusion', x: 74, y: 500, size: 10.5 },
    { text: 'B) Equal to 0.8 across all zones uniformly', x: 74, y: 484, size: 10.5 },
    { text: 'C) Lower than at the lung base because alveoli are compressed', x: 74, y: 468, size: 10.5 },
    { text: 'D) Zero due to complete capillary recruitment', x: 74, y: 452, size: 10.5 },

    { text: 'Q3. A rightward shift of the oxyhemoglobin dissociation curve is caused by', x: 54, y: 412, size: 11, bold: true },
    { text: 'which combination of physiological changes in exercising skeletal muscle?', x: 68, y: 396, size: 11 },
    { text: 'A) Decreased CO2, increased pH, decreased temperature', x: 74, y: 376, size: 10.5 },
    { text: 'B) Increased CO2, decreased pH, increased 2,3-BPG', x: 74, y: 360, size: 10.5 },
    { text: 'C) Decreased 2,3-BPG and elevated fetal hemoglobin', x: 74, y: 344, size: 10.5 },
    { text: 'D) Carbon monoxide binding to heme iron', x: 74, y: 328, size: 10.5 },

    { text: 'Q4. Pulmonary surfactant synthesized by type II pneumocytes reduces alveolar', x: 54, y: 288, size: 11, bold: true },
    { text: 'collapsing pressure primarily by lowering which physical parameter?', x: 68, y: 272, size: 11 },
    { text: 'A) Alveolar radius at functional residual capacity', x: 74, y: 252, size: 10.5 },
    { text: 'B) Airway laminar viscosity', x: 74, y: 236, size: 10.5 },
    { text: 'C) Surface tension at the air-liquid interface', x: 74, y: 220, size: 10.5 },
    { text: 'D) Chest wall outward elastic recoil', x: 74, y: 204, size: 10.5 },

    { text: 'Q5. Which mechanism explains hypoxic pulmonary vasoconstriction?', x: 54, y: 164, size: 11, bold: true },
    { text: 'A) Diverting blood flow away from poorly ventilated alveoli', x: 74, y: 144, size: 10.5 },
    { text: 'B) Maximizing right-to-left anatomic shunting', x: 74, y: 128, size: 10.5 },
    { text: 'C) Increasing systemic arterial compliance', x: 74, y: 112, size: 10.5 },
    { text: 'D) Dilating pulmonary arterioles in response to low PAO2', x: 74, y: 96, size: 10.5 },
  ]);

  // Page 4: Section 2 Answer Key + Explanations
  pages.push([
    { text: 'Answer Key', x: 54, y: 716, size: 14, bold: true },
    { text: 'Q. No.', x: 64, y: 690, size: 10.5, bold: true },
    { text: 'Ans', x: 148, y: 690, size: 10.5, bold: true },
    { text: '1', x: 64, y: 670, size: 10.5 },
    { text: 'D', x: 148, y: 670, size: 10.5 },
    { text: '2', x: 64, y: 652, size: 10.5 },
    { text: 'A', x: 148, y: 652, size: 10.5 },
    { text: '3', x: 64, y: 634, size: 10.5 },
    { text: 'B', x: 148, y: 634, size: 10.5 },
    { text: '4', x: 64, y: 616, size: 10.5 },
    { text: 'C', x: 148, y: 616, size: 10.5 },
    { text: '5', x: 64, y: 598, size: 10.5 },
    { text: 'A', x: 148, y: 598, size: 10.5 },

    { text: 'Detailed Solutions', x: 54, y: 554, size: 13, bold: true },
    { text: '1. D is correct. Residual volume remains in the lungs after forced exhalation and requires', x: 54, y: 530, size: 10 },
    { text: 'helium dilution or body plethysmography for measurement. 2. A is correct because gravity', x: 54, y: 515, size: 10 },
    { text: 'reduces perfusion more steeply than ventilation at the lung apex, raising the V/Q ratio near 3.0.', x: 54, y: 500, size: 10 },
    { text: '3. B is correct. The Bohr effect facilitates oxygen unloading in metabolically active tissues.', x: 54, y: 478, size: 10 },
    { text: '4. C is correct. By Laplace law (P = 2T/r), lowering surface tension prevents small alveolar collapse.', x: 54, y: 456, size: 10 },
    { text: '5. A is correct. Local alveolar hypoxia constricts nearby arterioles to optimize V/Q matching.', x: 54, y: 434, size: 10 },
  ]);

  // Page 5: Section 3 Renal Physiology Questions 1-4 + Answer Key + Prose
  pages.push([
    { text: 'Section 3: Renal Clearance & Acid-Base Balance', x: 54, y: 720, size: 17, bold: true },
    { text: 'Apply quantitative nephron physiology to the items below.', x: 54, y: 698, size: 10 },

    { text: '1) A substance that is freely filtered at the glomerulus and neither reabsorbed', x: 54, y: 660, size: 11, bold: true },
    { text: 'nor secreted by the renal tubules has a clearance equal to:', x: 68, y: 644, size: 11 },
    { text: 'A) Renal plasma flow', x: 74, y: 624, size: 10.5 },
    { text: 'B) Glomerular filtration rate', x: 74, y: 608, size: 10.5 },
    { text: 'C) Filtration fraction', x: 74, y: 592, size: 10.5 },
    { text: 'D) Free water clearance', x: 74, y: 576, size: 10.5 },

    { text: '2) Loop diuretics such as furosemide inhibit which membrane cotransporter', x: 54, y: 536, size: 11, bold: true },
    { text: 'in the thick ascending limb of the loop of Henle?', x: 68, y: 520, size: 11 },
    { text: 'A) Apical Na+/Cl- symporter', x: 74, y: 500, size: 10.5 },
    { text: 'B) Epithelial Na+ channel (ENaC)', x: 74, y: 484, size: 10.5 },
    { text: 'C) Apical Na+/K+/2Cl- cotransporter (NKCC2)', x: 74, y: 468, size: 10.5 },
    { text: 'D) Proximal Na+/glucose cotransporter (SGLT2)', x: 74, y: 452, size: 10.5 },

    { text: '3) Selective constriction of the efferent glomerular arteriole by angiotensin II', x: 54, y: 412, size: 11, bold: true },
    { text: 'produces which direct effect on GFR and renal plasma flow (RPF)?', x: 68, y: 396, size: 11 },
    { text: 'A) Increases GFR and decreases RPF, raising filtration fraction', x: 74, y: 376, size: 10.5 },
    { text: 'B) Decreases both GFR and RPF equally', x: 74, y: 360, size: 10.5 },
    { text: 'C) Increases both GFR and RPF simultaneously', x: 74, y: 344, size: 10.5 },
    { text: 'D) Decreases filtration fraction with unchanged GFR', x: 74, y: 328, size: 10.5 },

    { text: '4) In chronic respiratory acidosis, renal compensation restores arterial pH', x: 54, y: 288, size: 11, bold: true },
    { text: 'toward normal primarily through:', x: 68, y: 272, size: 11 },
    { text: 'A) Excretion of filtered bicarbonate in the proximal tubule', x: 74, y: 252, size: 10.5 },
    { text: 'B) Decreased ammoniagenesis and titratable acid excretion', x: 74, y: 236, size: 10.5 },
    { text: 'C) Increased H+ secretion and generation of new HCO3-', x: 74, y: 220, size: 10.5 },
    { text: 'D) Inhibition of carbonic anhydrase in intercalated cells', x: 74, y: 204, size: 10.5 },

    { text: 'Answer Key', x: 54, y: 162, size: 13, bold: true },
    { text: '1. B   2. C   3. A   4. C', x: 64, y: 140, size: 10.5 },

    { text: 'Rationale', x: 54, y: 112, size: 12, bold: true },
    { text: 'Inulin clearance defines GFR directly because filtered load equals excreted load without tubular modification.', x: 54, y: 94, size: 9.5 },
    { text: 'Angiotensin II preferentially constricts efferent arterioles to preserve glomerular hydrostatic pressure.', x: 54, y: 80, size: 9.5 },
  ]);

  // Assemble valid PDF 1.4 binary with Catalog, Pages, Outlines (Bookmarks), Fonts, and Page Streams
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  // Reserve IDs: 1 = Catalog, 2 = Pages, 3 = Font Regular, 4 = Font Bold, 5 = Outlines
  addObj(''); // 1 placeholder
  addObj(''); // 2 placeholder
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); // 3
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'); // 4
  addObj(''); // 5 Outlines placeholder

  const pageIds: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    const stream = buildPageStream(pages[i], i + 1, pages.length);
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  // Add PDF Outlines / Bookmarks for the 3 sections
  const outlineEntries = [
    { title: 'Section 1: Cardiovascular Physiology', pageId: pageIds[1] },
    { title: 'Section 2: Pulmonary Gas Exchange & Mechanics', pageId: pageIds[3] },
    { title: 'Section 3: Renal Clearance & Acid-Base Balance', pageId: pageIds[5] },
  ];

  const firstOutlineId = objects.length + 1;
  outlineEntries.forEach((entry, idx) => {
    const myId = firstOutlineId + idx;
    const prev = idx > 0 ? `/Prev ${myId - 1} 0 R` : '';
    const next = idx < outlineEntries.length - 1 ? `/Next ${myId + 1} 0 R` : '';
    addObj(
      `<< /Title (${escapePdfText(entry.title)}) /Parent 5 0 R ${prev} ${next} /Dest [${entry.pageId} 0 R /XYZ 0 740 null] >>`
    );
  });

  objects[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objects[4] = `<< /Type /Outlines /First ${firstOutlineId} 0 R /Last ${firstOutlineId + outlineEntries.length - 1} 0 R /Count ${outlineEntries.length} >>`;

  // Write PDF bytes with exact xref table offsets
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  const encoder = new TextEncoder();
  const uint8 = encoder.encode(pdf);
  return {
    fileName: 'Clinical Sciences QBank — Physiology Sample.pdf',
    buffer: uint8.buffer,
  };
}
