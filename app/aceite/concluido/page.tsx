// app/aceite/concluido/page.tsx — para onde o Stripe devolve quem aceitou pelo link.
//
// Sem login e SEM o link: o endereço de volta fica gravado no Stripe, e o
// link do aceite é uma chave — não vai para lá. Por isso esta página só lê
// o resultado (?plan=, ?cartao=) e o idioma, e diz o que aconteceu. A
// confirmação de verdade é do webhook; aqui é só a frase.

const FRASES: Record<string, Record<string, string>> = {
  pt: {
    titulo: 'Seu contrato com a Peace on Tax',
    debitoOk: 'Pronto! O pagamento automático foi cadastrado. A primeira cobrança acontece na data do contrato, e cada fatura chega por e-mail. Você já pode fechar esta página.',
    debitoCancelado: 'O cadastro do pagamento não foi concluído. Para tentar de novo, abra outra vez o link do e-mail — o seu aceite já está registrado.',
    cartaoOk: 'Cartão cadastrado. Ele fica autorizado para os serviços avulsos que você pedir — sempre depois de receber a fatura por e-mail. Você já pode fechar esta página.',
    cartaoCancelado: 'O cadastro do cartão não foi concluído. O contrato continua ativo; para cadastrar o cartão depois, fale conosco: (833) 732-2327.',
    pronto: 'Tudo certo. Você já pode fechar esta página.',
  },
  es: {
    titulo: 'Su contrato con Peace on Tax',
    debitoOk: '¡Listo! El pago automático fue registrado. El primer cobro ocurre en la fecha del contrato, y cada factura llega por correo. Ya puede cerrar esta página.',
    debitoCancelado: 'El registro del pago no se completó. Para intentar de nuevo, abra otra vez el enlace del correo — su aceptación ya está registrada.',
    cartaoOk: 'Tarjeta registrada. Queda autorizada para los servicios adicionales que usted solicite — siempre después de recibir la factura por correo. Ya puede cerrar esta página.',
    cartaoCancelado: 'El registro de la tarjeta no se completó. El contrato sigue activo; para registrar la tarjeta después, contáctenos: (833) 732-2327.',
    pronto: 'Todo listo. Ya puede cerrar esta página.',
  },
  en: {
    titulo: 'Your agreement with Peace on Tax',
    debitoOk: 'All set! Your automatic payment is set up. The first charge happens on the agreement date, and every invoice arrives by e-mail. You can close this page.',
    debitoCancelado: 'Payment setup was not completed. To try again, open the link in the e-mail once more — your acceptance is already recorded.',
    cartaoOk: 'Card saved. It is authorized for the additional services you request — always after you receive the invoice by e-mail. You can close this page.',
    cartaoCancelado: 'Card setup was not completed. Your agreement remains active; to add the card later, contact us: (833) 732-2327.',
    pronto: 'All set. You can close this page.',
  },
}

export default function AceiteConcluido({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const um = (k: string) => { const v = searchParams?.[k]; return Array.isArray(v) ? v[0] : v }
  const F = FRASES[um('lang') || ''] || FRASES.en
  const plan = um('plan'), cartao = um('cartao')
  const ok = plan === 'subscription_success' || cartao === 'ok' || (!plan && !cartao)
  const frase = plan === 'subscription_success' ? F.debitoOk
    : plan === 'cancelled' ? F.debitoCancelado
      : cartao === 'ok' ? F.cartaoOk
        : cartao === 'cancelado' ? F.cartaoCancelado
          : F.pronto
  return (
    <div>
      <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 21, color: '#0f2340', margin: '4px 0 14px' }}>{F.titulo}</h1>
      <div style={{ background: ok ? '#e8f5ee' : '#fff7e6', color: ok ? '#1a6b4a' : '#8a4a08', borderRadius: 12, padding: '16px 18px', fontSize: 15, lineHeight: 1.5, border: '1px solid #e2e8f4' }}>
        {frase}
      </div>
    </div>
  )
}
