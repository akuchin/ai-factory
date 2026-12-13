import nodemailer from 'nodemailer';
import type { ConfigHolder } from '../config-holder';
import { errorMessage } from '../util';

export interface Mail {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface MailSender {
  send(mail: Mail): Promise<void>;
}

export class SmtpMailSender implements MailSender {
  constructor(
    private readonly holder: ConfigHolder,
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  async send(mail: Mail): Promise<void> {
    const smtp = this.holder.current().notifications?.email?.smtp;
    if (!smtp) throw new Error('The email notifications are not set in factory.yaml.');
    const user = smtp.userEnv ? this.env[smtp.userEnv] : undefined;
    const pass = smtp.passwordEnv ? this.env[smtp.passwordEnv] : undefined;
    if (smtp.userEnv && !user) throw new Error(`The environment variable ${smtp.userEnv} is not set.`);
    if (smtp.passwordEnv && !pass) throw new Error(`The environment variable ${smtp.passwordEnv} is not set.`);
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });
    try {
      await transport.sendMail(mail);
    } catch (err) {
      const secrets = [user, pass].filter((v): v is string => !!v);
      throw new Error(secrets.reduce((text, v) => text.split(v).join('***'), errorMessage(err)));
    } finally {
      transport.close();
    }
  }
}
