const JSON_SHAPE = `{
  "tissGuideType": "consulta" | "sp_sadt" | null,
  "healthPlan": { "name": string | null, "registroAns": string | null },
  "patient": { "name": string | null, "cardNumber": string | null, "cardExpirationDate": string | null },
  "professional": {
    "name": string | null,
    "councilType": "CRM" | "CRO" | "CRP" | "COREN" | "CRN" | "CRF" | "CREFONO" | "CREFITO" | "CRESS" | "CRBIO" | "CRBM" | "CREF" | "CRMV" | "CRTR" | "OTHER" | null,
    "councilNumber": string | null,
    "councilUf": string | null,
    "cbosCode": string | null,
    "source": "executante" | "solicitante" | null
  },
  "requester": {
    "name": string | null,
    "councilType": "CRM" | "CRO" | "CRP" | "COREN" | "CRN" | "CRF" | "CREFONO" | "CREFITO" | "CRESS" | "CRBIO" | "CRBM" | "CREF" | "CRMV" | "CRTR" | "OTHER" | null,
    "councilNumber": string | null,
    "councilUf": string | null,
    "cbosCode": string | null
  },
  "procedures": [
    {
      "tissCode": string | null,
      "description": string | null,
      "requestedQuantity": number | null,
      "authorizedQuantity": number | null
    }
  ],
  "guide": {
    "operatorGuideNumber": string | null,
    "providerGuideNumber": string | null,
    "authorizationDate": string | null,
    "authorizationPassword": string | null,
    "passwordExpirationDate": string | null,
    "attendanceDate": string | null
  }
}`;

const FIELD_RULES = `Regras (obrigatórias):
- Copie o valor impresso ou manuscrito ao lado de cada rótulo. null SOMENTE se o campo estiver em branco ou ilegível. Não deixe null um valor que aparece na guia.
- Extraia pelo significado dos rótulos, não pela posição das caixas. Números TISS (1, 2, 3...) são só dica.
- Nunca invente nome, telefone, CPF, data, código ou operadora.
- NÃO copie títulos do formulário. "Guia de Consulta", "Guia de SP/SADT", "Padrão TISS", "TISS", "Consulta" e "SP/SADT" NÃO são plano de saúde, paciente, profissional nem procedimento.
- healthPlan.name = OPERADORA (logo ou nome: Unimed, CASSI, Amil, Bradesco, Geap, SulAmérica, etc.). healthPlan.registroAns = "Registro ANS" (somente os 6 dígitos). Se só houver o título da guia, name = null.
- patient.name = "Nome do Beneficiário" (campo 7). patient.cardNumber = "Número da Carteira" (campo 4). Validade da carteira só se estiver preenchida. Datas em YYYY-MM-DD (também aceite DD/MM/AAAA).
- professional.name = NOME DE PESSOA do profissional EXECUTANTE (consulta: campos 12 a 16; SP/SADT: equipe executante). Conselho, número, UF e CBO do executante. Se o executante estiver vazio na SP/SADT, use o solicitante e source="solicitante". "Profissional executante" / "Nome do profissional" são rótulos, não nomes. councilType: CRM, CRO, CRP, COREN, CRN, CRF, CREFONO, CREFITO, CRESS, CRBIO, CRBM, CREF, CRMV, CRTR ou OTHER.
- requester = profissional SOLICITANTE da SP/SADT (nome completo, conselho, número, UF e CBOS). Não copie o executante para requester. Em guia de consulta, deixe todos os campos de requester null.
- Procedimentos: na guia de consulta o código TUSS está no campo 21 (Código do Procedimento, 8 dígitos, ex. 10101012). A descrição costuma estar no campo 23 (Observação/Justificativa), NÃO ao lado do código. Na SP/SADT, leia as linhas da tabela de procedimentos. Ignore grade de execução vazia. authorizedQuantity = quantidade autorizada; se só houver solicitada, copie para authorizedQuantity.
- providerGuideNumber = campo 2 (Nº Guia no Prestador; na CASSI fica no canto superior direito). operatorGuideNumber = Número da Guia atribuído pela operadora (campo 3 em Consulta e campo 7 em SP/SADT padrão; priorize o rótulo). Em SP/SADT, não use o Número da Guia Principal. Extraia cada número do campo correspondente e use null para campos ausentes.
- attendanceDate = campo 18 (Data do Atendimento), formato YYYY-MM-DD.
- authorizationDate = data de autorização se estiver preenchida; se não houver, use a data do atendimento.
- authorizationPassword = senha de autorização impressa (rótulo "Senha", campo numérico ou alfanumérico de até 20 caracteres). NÃO use a validade da senha, a validade da carteira nem o número da guia. null se estiver em branco.
- passwordExpirationDate = validade da senha/autorização. NÃO use a validade da carteira e não invente data.
- tissGuideType: "consulta" ou "sp_sadt" conforme o TIPO do documento, nunca como nome de plano.`;

export const GUIDE_TRANSCRIPTION_PROMPT = `Esta imagem é uma guia TISS (formulário de convênio médico).

Transcreva TODO o texto impresso, linha a linha, na ordem em que aparece.
Copie nomes, números, códigos, datas e siglas exatamente.
Em cada campo, escreva o rótulo e o valor (exemplo: Registro ANS: 346659).
Não resuma. Não invente. Não explique. Só o texto da guia.`;

export const GUIDE_EXTRACTION_PROMPT = `Esta é a imagem de uma guia TISS brasileira (formulário de convênio médico). Os valores vêm só da imagem, nunca deste enunciado.

1) Em "transcript", transcreva TODO o texto visível, linha a linha, no formato "Rótulo: valor". Copie nomes, números, códigos, datas e siglas exatamente. Não resuma. Não explique.
2) Preencha os demais campos com os VALORES preenchidos nessa transcrição.

${FIELD_RULES}`;

export const GUIDE_JSON_EXTRACTION_PROMPT = `${GUIDE_EXTRACTION_PROMPT}

Responda APENAS um JSON neste formato:
{
  "transcript": string,
${JSON_SHAPE.trim().slice(1)}`;

export function extractionPromptFromTranscript(transcript: string): string {
  const clipped = transcript.trim().slice(0, 8000);
  return `O texto abaixo foi lido de uma guia TISS brasileira. Extraia um JSON. Copie cada valor que aparecer. Use null somente se o campo não estiver no texto. Não invente.

${FIELD_RULES}

Texto da guia:
"""
${clipped}
"""

Responda APENAS um JSON neste formato:
${JSON_SHAPE}`;
}
