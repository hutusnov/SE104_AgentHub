import prisma from '../config/prisma.js';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { ENV } from '../config/env.js';
import { UnauthorizedError, ForbiddenError } from './error.middleware.js';
import { UserRole } from '../config/constants.js';

export interface AuthUser {
  id: string;
  email: string;
  role: string;
  fullName: string;
  updatedAt?: Date;
  version?: number;
  dealerId?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const authenticate = (req: Request, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing or invalid Authorization header');
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, ENV.JWT_SECRET) as AuthUser;
    if (decoded.role === 'DEALER') {
      if (!decoded.dealerId) return next(new ForbiddenError());
      void prisma.user.findUnique({
        where: { id: decoded.id },
        select: { role: true, dealerId: true, updatedAt: true, dealer: { select: { status: true } } },
      }).then(user => {
        if (!user || user.role !== 'DEALER' || user.dealerId !== decoded.dealerId ||
            user.dealer?.status !== 'ACTIVE' || user.updatedAt.getTime() !== decoded.version) {
          return next(new UnauthorizedError('Phiên đại lý không còn hiệu lực'));
        }
        req.user = decoded;
        next();
      }).catch(next);
      return;
    }
    req.user = decoded;
    next();
  } catch (err) {
    throw new UnauthorizedError('Invalid or expired token');
  }
};

export const requireRoles = (...allowedRoles: string[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    if (req.user.role === UserRole.ADMIN) {
      return next(); // Admin has universal access
    }

    if (!allowedRoles.includes(req.user.role)) {
      throw new ForbiddenError(`Access denied. Required roles: ${allowedRoles.join(', ')}`);
    }

    next();
  };
};

export const generateToken = (user: AuthUser): string => {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      dealerId: user.dealerId,
      version: user.role === 'DEALER' ? user.updatedAt?.getTime() : undefined,
    },
    ENV.JWT_SECRET,
    { expiresIn: '7d' }
  );
};

